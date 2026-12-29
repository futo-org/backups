//! The part of the Stripe SDK for Node 23.2.0 that the billing provider uses, as it behaves on the wire.

mod decimal;
mod errors;
mod form;
mod webhook;

use std::collections::VecDeque;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use component::{Ctx, Error, HttpRequest, Result};
use js_compat::uri::encode_uri_component;
use js_compat::urls::JsUrl;
use js_compat::{JsDate, JsObject, JsValue, stringify};

use self::errors::{api_error, body_detail, connection_detail, connection_error, invalid_json, oauth_error};
use self::form::encode_form;
use crate::utils::js::{Answer, fetch, from_js_error, header, is_truthy, property, response_json};

pub use self::decimal::decimal;
pub use self::errors::{STRIPE_CARD_ERROR, STRIPE_ERROR};
pub use self::webhook::construct_event;

const HOST: &str = "https://api.stripe.com";
const API_VERSION: &str = "2026-11-18.endive";
const SDK_VERSION: &str = "23.2.0";
const USER_AGENT: &str = "Stripe/v1 NodeBindings/23.2.0";
const TIMEOUT: Duration = Duration::from_secs(80);
const RETRY_DELAY: Duration = Duration::from_millis(500);
const MAX_RETRIES: u32 = 2;
const MAX_BUFFERED_METRICS: usize = 100;

pub struct Call {
    method: &'static str,
    path: String,
    params: JsObject,
    idempotency_key: Option<String>,
}

impl Call {
    fn new(method: &'static str, path: impl Into<String>) -> Self {
        let (path, params) = (path.into(), JsObject::new());
        Self { method, path, params, idempotency_key: None }
    }

    pub fn get(path: impl Into<String>) -> Self {
        Self::new("GET", path)
    }

    pub fn post(path: impl Into<String>) -> Self {
        Self::new("POST", path)
    }

    pub fn delete(path: impl Into<String>) -> Self {
        Self::new("DELETE", path)
    }

    pub fn params(mut self, params: JsObject) -> Self {
        self.params = params;
        self
    }

    pub fn idempotency_key(mut self, key: String) -> Self {
        self.idempotency_key = Some(key);
        self
    }
}

pub fn path_of(resource: &str, id: &str) -> String {
    format!("/v1/{resource}/{}", encode_uri_component(id))
}

struct RequestMetrics {
    request_id: String,
    duration: i64,
}

pub struct Stripe {
    ctx: Ctx,
    secret_key: String,
    metrics: Mutex<VecDeque<RequestMetrics>>,
}

impl Stripe {
    pub fn new(ctx: Ctx, secret_key: String) -> Result<Self> {
        if secret_key.is_empty() {
            return Err(Error::plain("Neither apiKey nor config.authenticator provided"));
        }
        Ok(Self { ctx, secret_key, metrics: Mutex::default() })
    }

    pub async fn send(&self, call: &Call) -> Result<JsValue> {
        let request = self.request(call)?;
        let mut retries = 0;
        loop {
            let started_at = self.ctx.now();
            let signal = Some(self.ctx.clock.timeout_signal(TIMEOUT));
            let answer = fetch(&self.ctx, HttpRequest { signal, ..request.clone() }).await;
            if retries >= MAX_RETRIES || !answer.as_ref().map_or(true, asks_for_retry) {
                let answer = answer.map_err(|error| connection_error(connection_detail(&error), retries, None))?;
                return self.read(answer, started_at, retries).await;
            }
            drop(answer);
            self.ctx.clock.sleep(RETRY_DELAY).await;
            retries += 1;
        }
    }

    pub fn list(&self, call: Call) -> Pages<'_> {
        Pages { stripe: self, call, page: None, index: 0 }
    }

    fn request(&self, call: &Call) -> Result<HttpRequest> {
        let form = encode_form(&call.params);
        let is_post = call.method == "POST";
        let query = if is_post || call.params.is_empty() { String::new() } else { format!("?{form}") };
        let url = JsUrl::parse(&format!("{HOST}{}{query}", call.path)).map_err(from_js_error)?;
        let mut headers = vec![
            ("Accept", "application/json".to_owned()),
            ("Content-Type", "application/x-www-form-urlencoded".to_owned()),
            ("User-Agent", USER_AGENT.to_owned()),
            ("X-Stripe-Client-User-Agent", client_user_agent()),
        ];
        headers.extend(self.telemetry().map(|telemetry| ("X-Stripe-Client-Telemetry", telemetry)));
        headers.push(("Stripe-Version", API_VERSION.to_owned()));
        if is_post {
            let key = call.idempotency_key.clone();
            let key = key.unwrap_or_else(|| format!("stripe-node-retry-{}", self.ctx.random_uuid()));
            headers.push(("Idempotency-Key", key));
            headers.push(("Content-Length", form.len().to_string()));
        }
        headers.push(("Authorization", format!("Bearer {}", self.secret_key)));
        Ok(HttpRequest {
            method: call.method,
            url: url.href().to_owned(),
            headers: headers.into_iter().map(|(name, value)| (name.to_owned(), value)).collect(),
            body: is_post.then(|| form.into()),
            signal: None,
            follow_redirects: true,
        })
    }

    fn telemetry(&self) -> Option<String> {
        let RequestMetrics { request_id, duration } =
            self.metrics.lock().unwrap_or_else(PoisonError::into_inner).pop_front()?;
        let metrics = JsObject::new().with("request_id", request_id).with("request_duration_ms", duration as f64);
        stringify(&JsObject::new().with("last_request_metrics", metrics).into())
    }

    async fn read(&self, answer: Answer, started_at: JsDate, retries: u32) -> Result<JsValue> {
        let duration = self.ctx.now().millis() - started_at.millis();
        let headers: JsObject =
            answer.head.headers.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
        let request_id = headers.get("request-id").cloned().unwrap_or_default();
        let response = answer.read().await;
        let response =
            response.map_err(|error| connection_error(body_detail(&error), retries, Some(request_id.clone())))?;
        let answer = response_json(&response).map_err(|error| invalid_json(&error, request_id.clone()))?;
        let error = property(&answer, "error")?;
        if is_truthy(Some(error)) {
            return Err(refusal(&answer, error, response.status, headers, request_id));
        }
        if let JsValue::String(request_id) = request_id
            && !request_id.is_empty()
        {
            self.record(RequestMetrics { request_id, duration });
        }
        Ok(answer)
    }

    fn record(&self, metrics: RequestMetrics) {
        let mut buffered = self.metrics.lock().unwrap_or_else(PoisonError::into_inner);
        if buffered.len() <= MAX_BUFFERED_METRICS {
            buffered.push_back(metrics);
        }
    }
}

fn client_user_agent() -> String {
    let os = if cfg!(target_os = "macos") { "darwin" } else { std::env::consts::OS };
    let description = JsObject::new()
        .with("bindings_version", SDK_VERSION)
        .with("lang", "node")
        .with("typescript", "false")
        .with("lang_version", encode_uri_component(concat!("rust ", env!("CARGO_PKG_RUST_VERSION"))))
        .with("platform", encode_uri_component(&format!("{os} {}", std::env::consts::ARCH)))
        .with("httplib", "fetch");
    stringify(&description.into()).unwrap_or_default()
}

fn asks_for_retry(answer: &Answer) -> bool {
    match header(&answer.head, "stripe-should-retry").as_deref() {
        Some("false") => false,
        Some("true") => true,
        _ => answer.head.status == 409 || answer.head.status >= 500,
    }
}

fn refusal(answer: &JsValue, error: &JsValue, status: u16, headers: JsObject, request_id: JsValue) -> Error {
    let (raw, is_oauth) = match error {
        JsValue::String(kind) => {
            let message = answer.get("error_description").cloned().unwrap_or_default();
            (JsObject::new().with("type", kind.as_str()).with("message", message), true)
        }
        JsValue::Object(raw) => (raw.clone(), false),
        JsValue::Array(items) => {
            ((0..).map(|index: usize| index.to_string()).zip(items.iter().cloned()).collect(), false)
        }
        primitive => return unextendable(primitive),
    };
    let raw = raw.with("headers", headers).with("statusCode", status).with("requestId", request_id);
    if is_oauth { oauth_error(raw) } else { api_error(status, raw) }
}

fn unextendable(primitive: &JsValue) -> Error {
    let kind = if matches!(primitive, JsValue::Bool(_)) { "boolean" } else { "number" };
    let value = stringify(primitive).unwrap_or_default();
    Error::type_error(format!("Cannot create property 'headers' on {kind} '{value}'"))
}

/// `for await (const item of stripe.….list(params))`
pub struct Pages<'a> {
    stripe: &'a Stripe,
    call: Call,
    page: Option<JsValue>,
    index: usize,
}

impl Pages<'_> {
    pub async fn next(&mut self) -> Result<Option<JsValue>> {
        loop {
            let page = match self.page.take() {
                Some(page) => page,
                None => self.stripe.send(&self.call).await?,
            };
            let Some(items) = page.get("data").and_then(JsValue::as_array) else {
                let malformed = "Unexpected: Stripe API response does not have a well-formed `data` array.";
                return Err(Error::plain(malformed));
            };
            if let Some(item) = items.get(self.index).cloned() {
                self.index += 1;
                self.page = Some(page);
                return Ok(Some(item));
            }
            if !is_truthy(page.get("has_more")) {
                self.page = Some(page);
                return Ok(None);
            }
            let last_id = items.last().and_then(|item| item.get("id")).filter(|id| is_truthy(Some(id)));
            let last_id = last_id
                .cloned()
                .ok_or_else(|| Error::plain("Unexpected: No `id` found on the last item while auto-paging a list."))?;
            self.call.params.insert("starting_after", last_id);
            self.index = 0;
        }
    }
}
