use std::sync::Arc;

use component::{AbortSignal, Ctx, Error, HttpRequest, HttpResponse, Level, Model, Result, component};
use js_compat::urls::JsUrl;
use js_compat::{JsObject, JsValue, stringify};
use telemetry::error_fields;

use super::env::EmailEnv;
use super::throttle::{RequestThrottle, sleep};
use crate::js;
use crate::zod::Schema;

const BATCH_LIMIT: usize = 100;
const MAX_ATTEMPTS: u32 = 4;
const RATE_LIMITED: u16 = 429;

const SEND_RESPONSE: Schema = Schema::Object(&[&[("id", Schema::String(&[]))]]);
const BATCH_RESPONSE: Schema = Schema::Object(&[&[("data", Schema::Array { items: &SEND_RESPONSE, min: 0 })]]);

#[derive(Clone, Debug, Default, PartialEq, Model)]
pub struct EmailMessage {
    pub to: String,
    pub subject: String,
    pub html_body: String,
    pub text_body: String,
    #[model(optional)]
    pub tag: Option<String>,
    #[model(optional)]
    pub headers: Option<JsObject>,
}

#[derive(Clone, Debug, Default, Model)]
#[model(bridge)]
pub struct EmailSendOptions {
    #[model(optional)]
    pub idempotency_key: Option<String>,
    #[model(optional)]
    pub signal: Option<AbortSignal>,
}

#[derive(Clone, Debug, PartialEq, Model)]
pub struct EmailSendResult {
    pub to: String,
    pub error_code: f64,
    pub message: String,
}

#[component]
pub struct EmailRepository {
    ctx: Ctx,
    env: EmailEnv,
    throttle: Arc<RequestThrottle>,
}

#[component]
impl EmailRepository {
    pub fn new(ctx: Ctx) -> Result<Self> {
        Self::with_throttle(ctx, Arc::default())
    }

    #[js(skip)]
    pub fn with_throttle(ctx: Ctx, throttle: Arc<RequestThrottle>) -> Result<Self> {
        let env = EmailEnv::from_source(ctx.env.as_ref())?;
        Ok(Self { ctx, env, throttle })
    }

    pub fn is_enabled(&self) -> bool {
        self.api_key().is_some()
    }

    pub async fn send(&self, message: EmailMessage, #[js(optional)] options: EmailSendOptions) -> Result<()> {
        let Some(api_key) = self.api_key() else {
            self.log_skipped(std::slice::from_ref(&message));
            return Ok(());
        };
        let body = self.to_resend_message(message);
        let response = self
            .request(api_key, "/emails", &body.into(), options.idempotency_key.as_deref(), options.signal.as_ref())
            .await?;
        SEND_RESPONSE.parse(&response).map(drop)
    }

    pub async fn send_batch(
        &self,
        messages: Vec<EmailMessage>,
        #[js(optional)] options: EmailSendOptions,
    ) -> Result<Vec<EmailSendResult>> {
        if messages.is_empty() {
            return Ok(Vec::new());
        }
        let Some(api_key) = self.api_key() else {
            self.log_skipped(&messages);
            let disabled = |message: EmailMessage| EmailSendResult {
                to: message.to,
                error_code: 0.0,
                message: "Email sending disabled".into(),
            };
            return Ok(messages.into_iter().map(disabled).collect());
        };
        let mut results = Vec::with_capacity(messages.len());
        for (index, chunk) in messages.chunks(BATCH_LIMIT).enumerate() {
            let idempotency_key =
                options.idempotency_key.as_ref().filter(|key| !key.is_empty()).map(|key| format!("{key}/{index}"));
            match self.send_chunk(api_key, chunk, idempotency_key.as_deref()).await {
                Ok(ids) => results.extend(outcomes(chunk, 0.0, ids)),
                Err(error) => {
                    let message = format!("Resend rejected a batch of {} emails", chunk.len());
                    self.ctx.log.log(Level::Error, None, &message, error_fields(&error));
                    let error_code = error.upstream_status().map_or(1.0, f64::from);
                    results.extend(outcomes(chunk, error_code, std::iter::repeat(error.to_string())));
                }
            }
        }
        Ok(results)
    }

    fn api_key(&self) -> Option<&str> {
        self.env.resend_api_key.as_deref().filter(|key| !key.is_empty())
    }

    fn log_skipped(&self, messages: &[EmailMessage]) {
        let recipients: Vec<&str> = messages.iter().map(|message| message.to.as_str()).collect();
        let subject = messages.first().map_or(JsValue::Undefined, |message| message.subject.as_str().into());
        let fields = JsObject::new().with("to", recipients).with("subject", subject);
        self.ctx.log.log(Level::Info, None, "RESEND_API_KEY is not set — skipping email send", fields);
    }

    fn to_resend_message(&self, message: EmailMessage) -> JsObject {
        let mut body = JsObject::new()
            .with("from", self.env.email_from_address.as_str())
            .with("to", vec![message.to])
            .with("subject", message.subject)
            .with("html", message.html_body)
            .with("text", message.text_body);
        if let Some(tag) = message.tag {
            body.insert("tags", vec![JsObject::new().with("name", "category").with("value", tag)]);
        }
        if let Some(headers) = message.headers {
            body.insert("headers", headers);
        }
        body
    }

    async fn send_chunk(
        &self,
        api_key: &str,
        chunk: &[EmailMessage],
        idempotency_key: Option<&str>,
    ) -> Result<Vec<String>> {
        let body: Vec<JsObject> = chunk.iter().map(|message| self.to_resend_message(message.clone())).collect();
        let response = self.request(api_key, "/emails/batch", &body.into(), idempotency_key, None).await?;
        let parsed = BATCH_RESPONSE.parse(&response)?;
        let queued = parsed.get("data").and_then(JsValue::as_array).unwrap_or_default();
        if queued.len() != chunk.len() {
            return Err(Error::plain(format!("Resend queued {} of {} batched emails", queued.len(), chunk.len())));
        }
        let id = |email: &JsValue| email.get("id").and_then(JsValue::as_str).unwrap_or_default().to_owned();
        Ok(queued.iter().map(id).collect())
    }

    async fn request(
        &self,
        api_key: &str,
        path: &str,
        body: &JsValue,
        idempotency_key: Option<&str>,
        signal: Option<&AbortSignal>,
    ) -> Result<JsValue> {
        let mut attempt = 1;
        loop {
            self.throttle.wait(&self.ctx, self.env.resend_min_request_interval_ms, signal).await?;
            let request = self.resend_request(api_key, path, body, idempotency_key, signal)?;
            let response = self.ctx.http.open(request).await?;
            if response.status != RATE_LIMITED || attempt == MAX_ATTEMPTS {
                return parse(path, &response.read().await?);
            }
            let fields = JsObject::new().with("path", path).with("attempt", attempt);
            self.ctx.log.log(Level::Warn, None, "Resend rate limited the request; retrying", fields);
            sleep(&self.ctx, retry_delay(&response.headers, attempt), signal).await?;
            attempt += 1;
        }
    }

    fn resend_request(
        &self,
        api_key: &str,
        path: &str,
        body: &JsValue,
        idempotency_key: Option<&str>,
        signal: Option<&AbortSignal>,
    ) -> Result<HttpRequest> {
        let mut headers = vec![
            ("Content-Type".to_owned(), "application/json".to_owned()),
            ("Accept".to_owned(), "application/json".to_owned()),
            ("Authorization".to_owned(), format!("Bearer {api_key}")),
        ];
        if let Some(key) = idempotency_key.filter(|key| !key.is_empty()) {
            headers.push(("Idempotency-Key".to_owned(), key.to_owned()));
        }
        let url = JsUrl::join(&self.env.resend_api_url, path)
            .map_err(|error| js::error(error).with_code("ERR_INVALID_URL"))?;
        Ok(HttpRequest {
            method: "POST",
            url: url.href().to_owned(),
            headers,
            body: stringify(body).map(Into::into),
            signal: signal.cloned(),
            follow_redirects: true,
        })
    }
}

fn outcomes(
    chunk: &[EmailMessage],
    error_code: f64,
    messages: impl IntoIterator<Item = String>,
) -> impl Iterator<Item = EmailSendResult> {
    chunk.iter().zip(messages).map(move |(email, message)| EmailSendResult {
        to: email.to.clone(),
        error_code,
        message,
    })
}

fn retry_delay(headers: &[(String, String)], attempt: u32) -> f64 {
    let mut retry_after =
        headers.iter().filter(|(name, _)| name.eq_ignore_ascii_case("retry-after")).map(|(_, value)| value);
    let seconds = match (retry_after.next(), retry_after.next()) {
        (Some(value), None) => js::to_number(value),
        _ => f64::NAN,
    };
    if seconds.is_finite() { seconds * 1000.0 } else { f64::from(attempt) * 1000.0 }
}

fn parse(path: &str, response: &HttpResponse) -> Result<JsValue> {
    let text = js::decode_utf8(&response.body);
    if (200..300).contains(&response.status) {
        return js::json_parse(&text);
    }
    let (status, reason) = (response.status, &response.status_text);
    let error = Error::new("ResendError", format!("Resend {path} failed: {status} {reason} — {text}"));
    Err(error.with_name("Error").with_upstream_status(status).with_field("status", status))
}
