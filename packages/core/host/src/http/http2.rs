use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use bytes::Bytes;
use component::Error;
use h2::client::{Builder, SendRequest};
use h2::{Reason, RecvStream};
use http::header::{CONTENT_LENGTH, HeaderName, HeaderValue};
use http::{HeaderMap, Method, Request, Uri};
use tokio::time::timeout;

use super::connection::{Broken, Io, PATIENCE};
use super::errors::{SocketInfo, http2_body_timeout, http2_headers_timeout, informational, length_mismatch, socket};
use super::parser::Head;
use super::request::{Wire, latin1};
use crate::system_error::stream_error;

const STREAM_WINDOW: u32 = 256 * 1024;
const CONNECTION_WINDOW: u32 = 512 * 1024;

#[derive(Clone)]
pub struct Session {
    sender: SendRequest<Bytes>,
    info: SocketInfo,
    is_closed: Arc<AtomicBool>,
    streams: Arc<AtomicU64>,
}

pub enum Refused {
    /// The server did not process the request, which can be sent again.
    Unprocessed(Error),
    Failed(Error),
}

impl Session {
    pub async fn start(stream: Box<dyn Io>, info: SocketInfo) -> Result<Self, Error> {
        let mut builder = Builder::new();
        builder.enable_push(false).initial_window_size(STREAM_WINDOW).initial_connection_window_size(CONNECTION_WINDOW);
        let (sender, connection) = builder.handshake(stream).await.map_err(|error| failure(&error, &info))?;
        let is_closed = Arc::new(AtomicBool::new(false));
        let closed = is_closed.clone();
        tokio::spawn(async move {
            let _ = connection.await;
            closed.store(true, Ordering::Release);
        });
        Ok(Self { sender, info, is_closed, streams: Arc::default() })
    }

    pub fn is_open(&self) -> bool {
        !self.is_closed.load(Ordering::Acquire)
    }

    pub fn opened(&self) -> u64 {
        self.streams.load(Ordering::Relaxed)
    }

    pub async fn send(&self, wire: &Wire) -> Result<(Head, Incoming), Refused> {
        let request = request(wire).map_err(Refused::Failed)?;
        let refused = |error: h2::Error| match error.reason() {
            Some(Reason::REFUSED_STREAM) => Refused::Unprocessed(failure(&error, &self.info)),
            _ if error.is_go_away() && error.is_remote() => Refused::Unprocessed(failure(&error, &self.info)),
            _ => Refused::Failed(failure(&error, &self.info)),
        };
        let mut sender = self.sender.clone().ready().await.map_err(refused)?;
        self.streams.fetch_add(1, Ordering::Relaxed);
        let (response, mut body) = sender.send_request(request, wire.body.is_empty()).map_err(refused)?;
        if !wire.body.is_empty() {
            body.send_data(wire.body.clone(), true).map_err(refused)?;
        }
        let response = timeout(PATIENCE, response).await;
        let response = response.map_err(|_| Refused::Failed(http2_headers_timeout(PATIENCE)))?.map_err(refused)?;
        let (parts, stream) = response.into_parts();
        let has_length = !wire.is_head() && parts.status.as_u16() != 304;
        let headers = joined(&parts.headers);
        let declared = headers.iter().find(|(name, _)| has_length && name == "content-length");
        let declared = declared.map(|(_, value)| js_compat::to_number(value));
        let head = Head { status: parts.status.as_u16(), status_text: String::new(), headers };
        Ok((head, Incoming { stream, declared, session: self.clone() }))
    }
}

fn request(wire: &Wire) -> Result<Request<()>, Error> {
    let invalid = |error: http::Error| informational(error.to_string());
    let scheme = if wire.is_secure { "https" } else { "http" };
    let uri =
        Uri::builder().scheme(scheme).authority(&*wire.host).path_and_query(&*wire.path).build().map_err(invalid)?;
    let method = Method::from_bytes(wire.method.as_bytes()).map_err(|error| invalid(error.into()))?;
    let mut request = Request::builder().method(method).uri(uri).body(()).map_err(invalid)?;
    let headers = request.headers_mut();
    for (name, value) in &wire.headers {
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|error| invalid(error.into()))?;
        let value =
            HeaderValue::from_bytes(&latin1(value).collect::<Vec<_>>()).map_err(|error| invalid(error.into()))?;
        headers.append(name, value);
    }
    if wire.sends_length() {
        headers.insert(CONTENT_LENGTH, wire.body.len().into());
    }
    Ok(request)
}

/// Of these Node keeps the first and drops the others.
const SINGLE: [&str; 33] = [
    "access-control-allow-credentials",
    "access-control-max-age",
    "access-control-request-method",
    "age",
    "authorization",
    "content-language",
    "content-length",
    "content-location",
    "content-md5",
    "content-range",
    "content-type",
    "date",
    "dnt",
    "etag",
    "expires",
    "from",
    "host",
    "if-match",
    "if-modified-since",
    "if-none-match",
    "if-range",
    "if-unmodified-since",
    "last-modified",
    "location",
    "max-forwards",
    "proxy-authorization",
    "range",
    "referer",
    "retry-after",
    "tk",
    "upgrade-insecure-requests",
    "user-agent",
    "x-content-type-options",
];

fn joined(received: &HeaderMap) -> Vec<(String, String)> {
    let text = |value: &HeaderValue| value.as_bytes().iter().map(|byte| char::from(*byte)).collect::<String>();
    let mut headers = Vec::with_capacity(received.len());
    for name in received.keys() {
        let mut values = received.get_all(name).iter().map(text);
        match name.as_str() {
            "set-cookie" => headers.extend(values.map(|value| (name.to_string(), value))),
            single if SINGLE.contains(&single) => headers.extend(values.next().map(|value| (name.to_string(), value))),
            "cookie" => headers.push((name.to_string(), values.collect::<Vec<_>>().join("; "))),
            _ => headers.push((name.to_string(), values.collect::<Vec<_>>().join(", "))),
        }
    }
    headers
}

pub struct Incoming {
    stream: RecvStream,
    declared: Option<f64>,
    session: Session,
}

impl Incoming {
    pub fn session(&self) -> &Session {
        &self.session
    }

    pub async fn body(&mut self) -> Result<Vec<u8>, Broken> {
        let mut received = Vec::new();
        loop {
            let chunk = match timeout(PATIENCE, self.stream.data()).await {
                Err(_) => return Err(Broken { received, cause: http2_body_timeout(PATIENCE) }),
                Ok(Some(Err(error))) => return Err(self.broken(received, &error)),
                Ok(Some(Ok(chunk))) => chunk,
                Ok(None) => break,
            };
            let _ = self.stream.flow_control().release_capacity(chunk.len());
            received.extend_from_slice(&chunk);
        }
        if self.declared.is_some_and(|declared| declared != received.len() as f64) {
            return Err(Broken { received, cause: length_mismatch() });
        }
        Ok(received)
    }

    /// The library checks the length by itself and resets the stream when it is wrong.
    fn broken(&self, received: Vec<u8>, error: &h2::Error) -> Broken {
        let cause = failure(error, &self.session.info);
        let is_mismatch = error.reason() == Some(Reason::PROTOCOL_ERROR) && self.declared.is_some();
        let cause = if is_mismatch { wrong_length(cause) } else { cause };
        Broken { received, cause }
    }
}

fn wrong_length(reset: Error) -> Error {
    length_mismatch().with_field("http2ErrorCode", u32::from(Reason::PROTOCOL_ERROR)).with_cause(reset)
}

fn failure(error: &h2::Error, info: &SocketInfo) -> Error {
    if let Some(error) = error.get_io() {
        return match error.kind() {
            std::io::ErrorKind::UnexpectedEof | std::io::ErrorKind::BrokenPipe => {
                socket("other side closed", info).with_field("http2ErrorCode", u32::from(Reason::INTERNAL_ERROR))
            }
            _ => stream_error(error, "read"),
        };
    }
    let Some(reason) = error.reason() else { return informational(error.to_string()) };
    let code = u32::from(reason);
    if error.is_go_away() {
        let message = format!("HTTP/2: \"GOAWAY\" frame received with code {code}");
        return if reason == Reason::NO_ERROR { informational(message) } else { socket(message, info) };
    }
    let closed = Error::plain(format!("Stream closed with error code {}", reason_name(code)))
        .with_code("ERR_HTTP2_STREAM_ERROR")
        .with_field("code", "ERR_HTTP2_STREAM_ERROR");
    if error.is_remote() { closed.with_field("http2ErrorCode", code) } else { closed }
}

fn reason_name(code: u32) -> String {
    const NAMES: [&str; 14] = [
        "NO_ERROR",
        "PROTOCOL_ERROR",
        "INTERNAL_ERROR",
        "FLOW_CONTROL_ERROR",
        "SETTINGS_TIMEOUT",
        "STREAM_CLOSED",
        "FRAME_SIZE_ERROR",
        "REFUSED_STREAM",
        "CANCEL",
        "COMPRESSION_ERROR",
        "CONNECT_ERROR",
        "ENHANCE_YOUR_CALM",
        "INADEQUATE_SECURITY",
        "HTTP_1_1_REQUIRED",
    ];
    NAMES.get(code as usize).map_or_else(|| code.to_string(), |name| format!("NGHTTP2_{name}"))
}
