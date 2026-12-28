use std::borrow::Cow;
use std::fmt;
use std::io::Write;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use component::EnvSource;
use http::{HeaderMap, HeaderName, HeaderValue, Method, Request, Uri, header};
use http_body_util::{BodyExt, Full};
use hyper::ext::ReasonPhrase;
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::{TokioExecutor, TokioTimer};
use js_compat::JsObject;
use js_compat::uri::decode_uri_component;
use js_compat::urls::JsUrl;
use tokio::sync::Semaphore;
use tokio::time::{Instant, sleep, timeout};

use crate::diag::Diag;
use crate::env;

const CONCURRENCY_LIMIT: u32 = 30;
const DEFAULT_TIMEOUT_MS: f64 = 10_000.0;
const MAX_ATTEMPTS: u32 = 5;
const INITIAL_BACKOFF_MS: f64 = 1000.0;
const MAX_BACKOFF_MS: f64 = 5000.0;
const BACKOFF_MULTIPLIER: f64 = 1.5;
const JITTER: f64 = 0.2;
const USER_AGENT: &str = "OTel-OTLP-Exporter-JavaScript/0.211.0";

type HttpClient = Client<HttpsConnector<HttpConnector>, Full<Bytes>>;

pub(crate) struct ExportError {
    name: &'static str,
    message: String,
    code: Option<String>,
}

impl ExportError {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self { name: "Error", message: message.into(), code: None }
    }

    fn exporter(message: impl Into<String>, status: Option<u16>) -> Self {
        Self { name: "OTLPExporterError", message: message.into(), code: status.map(|status| status.to_string()) }
    }

    pub(crate) fn report(&self) -> JsObject {
        let mut report = JsObject::new().with("stack", self.to_string()).with("message", self.message.as_str());
        if let Some(code) = &self.code {
            report.insert("code", code.as_str());
        }
        report.with("name", self.name)
    }
}

impl fmt::Display for ExportError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.name, self.message)
    }
}

enum Response {
    Success,
    Retryable { after_ms: Option<f64>, error: Option<ExportError> },
    Failure(ExportError),
}

pub(crate) struct OtlpExporter {
    client: HttpClient,
    uri: Uri,
    headers: HeaderMap,
    timeout_ms: f64,
    gzip: bool,
    slots: Arc<Semaphore>,
    diag: Diag,
}

impl OtlpExporter {
    pub(crate) fn new(url: &str, signal: &str, source: &dyn EnvSource, diag: Diag) -> Result<Arc<Self>, String> {
        let uri = parse_url(url)
            .ok_or_else(|| format!("Configuration: Could not parse user-provided export URL: '{url}'"))?;
        let connector = HttpsConnectorBuilder::new()
            .with_provider_and_webpki_roots(rustls::crypto::aws_lc_rs::default_provider())
            .map_err(|error| error.to_string())?
            .https_or_http()
            .enable_http1()
            .build();
        let gzip = compression(source, signal).as_deref() == Some("gzip");
        Ok(Arc::new(Self {
            client: Client::builder(TokioExecutor::new()).pool_timer(TokioTimer::new()).build(connector),
            uri,
            headers: headers(source, signal, gzip),
            timeout_ms: timeout_ms(source, signal),
            gzip,
            slots: Arc::new(Semaphore::new(CONCURRENCY_LIMIT as usize)),
            diag,
        }))
    }

    pub(crate) fn begin(self: &Arc<Self>, body: Bytes) -> impl Future<Output = Result<(), ExportError>> + Send + use<> {
        let exporter = self.clone();
        let slot = self.slots.clone().try_acquire_owned();
        async move {
            let _slot = slot.map_err(|_| ExportError::new("Concurrent export limit reached"))?;
            match exporter.send_with_retries(exporter.compress(body)).await {
                Response::Success => Ok(()),
                Response::Retryable { error, .. } => {
                    Err(error.unwrap_or_else(|| ExportError::exporter("Export failed with retryable status", None)))
                }
                Response::Failure(error) => Err(error),
            }
        }
    }

    pub(crate) async fn wait_idle(&self) {
        let _all = self.slots.acquire_many(CONCURRENCY_LIMIT).await;
    }

    async fn send_with_retries(&self, body: Bytes) -> Response {
        let started = Instant::now();
        let mut next_backoff = INITIAL_BACKOFF_MS;
        let mut response = self.send(body.clone(), self.timeout_ms).await;
        for _ in 0..MAX_ATTEMPTS {
            let Response::Retryable { after_ms, .. } = &response else { break };
            let backoff = (next_backoff * (1.0 + jitter())).clamp(0.0, MAX_BACKOFF_MS);
            next_backoff *= BACKOFF_MULTIPLIER;
            let retry_in = after_ms.unwrap_or(backoff);
            let remaining = self.timeout_ms - started.elapsed().as_millis() as f64;
            if retry_in > remaining {
                self.diag.info(&format!(
                    "Export retry time {}ms exceeds remaining timeout {}ms, not retrying further.",
                    retry_in.round(),
                    remaining.round()
                ));
                return response;
            }
            sleep(milliseconds(retry_in.max(1.0))).await;
            response = self.send(body.clone(), remaining).await;
        }
        match &response {
            Response::Retryable { .. } => {
                self.diag.info(&format!("Export failed after maximum retry attempts ({MAX_ATTEMPTS})."));
            }
            Response::Failure(error) => {
                self.diag.info(&format!("Export failed with non-retryable error: {error}"));
            }
            Response::Success => {}
        }
        response
    }

    async fn send(&self, body: Bytes, timeout_ms: f64) -> Response {
        match timeout(milliseconds(timeout_ms), self.request(body)).await {
            Ok(response) => response,
            Err(_) => Response::Retryable { after_ms: None, error: Some(ExportError::new("Request timed out")) },
        }
    }

    async fn request(&self, body: Bytes) -> Response {
        let mut request = Request::new(Full::new(body));
        *request.method_mut() = Method::POST;
        *request.uri_mut() = self.uri.clone();
        *request.headers_mut() = self.headers.clone();
        let response = match self.client.request(request).await {
            Ok(response) => response,
            Err(error) => return network_failure(&error),
        };
        let (parts, body) = response.into_parts();
        let _ = body.collect().await;
        match parts.status.as_u16() {
            ..299 => Response::Success,
            429 | 502 | 503 | 504 => {
                let after_ms = parts.headers.get(header::RETRY_AFTER).and_then(|value| value.to_str().ok());
                Response::Retryable { after_ms: after_ms.map(retry_after_ms), error: None }
            }
            status => Response::Failure(ExportError::exporter(reason(&parts), Some(status))),
        }
    }

    fn compress(&self, body: Bytes) -> Bytes {
        if !self.gzip {
            return body;
        }
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        match encoder.write_all(&body).and_then(|()| encoder.finish()) {
            Ok(compressed) => compressed.into(),
            Err(_) => body,
        }
    }
}

fn milliseconds(value: f64) -> Duration {
    Duration::from_secs_f64((value / 1000.0).clamp(0.0, 1e9))
}

fn jitter() -> f64 {
    fastrand::f64() * (2.0 * JITTER) - JITTER
}

fn parse_url(url: &str) -> Option<Uri> {
    let url = JsUrl::parse(url).ok()?;
    let scheme = if url.protocol() == "http:" { "http" } else { "https" };
    format!("{scheme}://{}{}", url.host(), url.pathname()).parse().ok()
}

fn network_failure(error: &(dyn std::error::Error + 'static)) -> Response {
    let chain = || std::iter::successors(Some(error), |error| error.source());
    let is_protocol_error = |error: &(dyn std::error::Error + 'static)| {
        error.downcast_ref::<std::io::Error>().is_some_and(|error| error.kind() == std::io::ErrorKind::InvalidData)
            || error.downcast_ref::<hyper::Error>().is_some_and(hyper::Error::is_parse)
    };
    let message = chain().last().map(ToString::to_string).unwrap_or_default();
    if chain().any(is_protocol_error) {
        Response::Failure(ExportError::new(message))
    } else {
        Response::Retryable { after_ms: None, error: Some(ExportError::new(message)) }
    }
}

fn reason(response: &http::response::Parts) -> String {
    let custom = response.extensions.get::<ReasonPhrase>().map(|reason| String::from_utf8_lossy(reason.as_bytes()));
    custom.map_or_else(|| response.status.canonical_reason().unwrap_or_default().to_owned(), Cow::into_owned)
}

fn retry_after_ms(value: &str) -> f64 {
    let seconds = js_compat::numbers::parse_int_decimal(value);
    if seconds.is_finite() {
        return if seconds > 0.0 { seconds * 1000.0 } else { -1.0 };
    }
    let date = js_compat::parse_date(value, &js_compat::Zone::utc());
    date.map_or(0.0, |date| (date.millis() - crate::now_millis()).max(0) as f64)
}

fn timeout_ms(source: &dyn EnvSource, signal: &str) -> f64 {
    [format!("OTEL_EXPORTER_OTLP_{signal}_TIMEOUT"), "OTEL_EXPORTER_OTLP_TIMEOUT".to_owned()]
        .iter()
        .find_map(|name| env::number(source, name).filter(|timeout| timeout.is_finite() && *timeout > 0.0))
        .unwrap_or(DEFAULT_TIMEOUT_MS)
}

fn compression(source: &dyn EnvSource, signal: &str) -> Option<String> {
    [format!("OTEL_EXPORTER_OTLP_{signal}_COMPRESSION"), "OTEL_EXPORTER_OTLP_COMPRESSION".to_owned()]
        .iter()
        .filter_map(|name| env::string(source, name))
        .map(|value| js_compat::trim(&value).to_owned())
        .find(|value| value == "none" || value == "gzip")
}

fn headers(source: &dyn EnvSource, signal: &str, gzip: bool) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for name in ["OTEL_EXPORTER_OTLP_HEADERS".to_owned(), format!("OTEL_EXPORTER_OTLP_{signal}_HEADERS")] {
        let list = env::string(source, &name).unwrap_or_default();
        for (name, value) in list.split(',').filter_map(parse_header) {
            headers.insert(name, value);
        }
    }
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/x-protobuf"));
    headers.insert(header::USER_AGENT, HeaderValue::from_static(USER_AGENT));
    if gzip {
        headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    headers
}

fn parse_header(entry: &str) -> Option<(HeaderName, HeaderValue)> {
    let (name, value) = entry.split(';').next()?.split_once('=')?;
    let name = HeaderName::try_from(decode_header_part(name)?.as_ref()).ok()?;
    let value = decode_header_part(value)?;
    let latin1: Option<Vec<u8>> = value.chars().map(|character| u8::try_from(u32::from(character)).ok()).collect();
    Some((name, HeaderValue::from_bytes(&latin1?).ok()?))
}

fn decode_header_part(text: &str) -> Option<Cow<'_, str>> {
    decode_uri_component(js_compat::trim(text)).ok().filter(|text| !text.is_empty())
}
