use component::{Ctx, Error, Level, MetricKind};
use js_compat::{JsDate, JsObject, JsValue};

use crate::errors::{error_name, error_status, error_summary};
use crate::{OtelEnv, WideContextRepository};

const SLOW_MS: f64 = 500.0;

#[derive(Clone, Copy, Debug)]
pub struct WideRequest<'a> {
    pub method: &'a str,
    pub path: &'a str,
    pub request_id: Option<&'a str>,
    pub sdk_version: Option<&'a str>,
    pub host_app: Option<&'a str>,
    pub host_version: Option<&'a str>,
}

impl WideRequest<'_> {
    pub(crate) fn event(&self, ctx: &Ctx, started: JsDate) -> JsObject {
        let header = |value: Option<&str>| value.map_or(JsValue::Undefined, JsValue::from);
        JsObject::new()
            .with("request_id", self.request_id.map_or_else(|| ctx.random_uuid(), str::to_owned))
            .with("timestamp", started.to_iso_string())
            .with("method", self.method)
            .with("path", self.path)
            .with("sdk_version", header(self.sdk_version))
            .with("host_app", header(self.host_app))
            .with("host_version", header(self.host_version))
    }
}

pub(crate) fn record_request(ctx: &Ctx, handler: &str, method: &str, event: &JsObject) {
    let mut attributes = JsObject::new()
        .with("handler", handler)
        .with("method", method)
        .with("status", event.get("status_code").cloned().unwrap_or_default());
    for key in ["customerId", "repositoryId"] {
        if let Some(value) = event.get(key).and_then(JsValue::as_str) {
            attributes.insert(key, value);
        }
    }
    let description = Some("API requests by handler, status, and customer");
    ctx.metrics.record(MetricKind::Counter, "api_request_count", description, 1.0, attributes);
}

#[derive(Clone)]
pub struct LoggingInterceptor {
    ctx: Ctx,
    wide_context: WideContextRepository,
    sample_rate: f64,
}

impl LoggingInterceptor {
    fn is_sampled(&self) -> bool {
        self.sample_rate >= 1.0 || (self.sample_rate > 0.0 && random_unit(&self.ctx) < self.sample_rate)
    }

    pub fn new(ctx: Ctx, wide_context: WideContextRepository, env: &OtelEnv) -> Self {
        let sample_rate = if env.is_development() { 1.0 } else { env.sample_rate };
        Self { ctx, wide_context, sample_rate }
    }

    pub fn intercept(&self, request: &WideRequest<'_>, handler: &str) -> InterceptedRequest {
        let started = self.ctx.clock.now();
        let message = format!("{} {handler}", request.method);
        InterceptedRequest {
            interceptor: self.clone(),
            started,
            handler: handler.to_owned(),
            method: request.method.to_owned(),
            event: request.event(&self.ctx, started).with("_msg", message),
        }
    }
}

pub struct InterceptedRequest {
    interceptor: LoggingInterceptor,
    started: JsDate,
    handler: String,
    method: String,
    event: JsObject,
}

impl InterceptedRequest {
    pub fn next(&mut self, status_code: u16) {
        self.succeed(status_code);
        self.log_success(self.event.clone());
    }

    pub fn complete(mut self, status_code: u16) {
        self.succeed(status_code);
        let event = std::mem::take(&mut self.event);
        self.log_success(event);
    }

    fn succeed(&mut self, status_code: u16) {
        let duration = self.elapsed();
        self.event.insert("status_code", if status_code == 0 { -1.0 } else { f64::from(status_code) });
        self.event.insert("outcome", "success");
        self.event.insert("duration_ms", duration as f64);
        self.append_message(" (OK)");
        self.apply_and_count();
        if is_slow(&self.event) {
            let message = format!("[SLOW] {}", self.message());
            self.event.insert("_msg", message);
        }
    }

    pub fn error(mut self, error: &Error) {
        self.event.insert("status_code", error_status(error));
        self.event.insert("outcome", "error");
        if self.event.get("error").is_none_or(JsValue::is_nullish) {
            self.event.insert("error", error_summary(error));
        }
        let duration = self.elapsed();
        self.event.insert("duration_ms", duration as f64);
        self.append_message(&format!(" (ERROR {})", error_name(error)));
        self.apply_and_count();
        self.interceptor.ctx.log.log(Level::Error, None, "", self.event);
    }

    fn log_success(&self, event: JsObject) {
        let sink = &self.interceptor.ctx.log;
        if is_slow(&event) {
            sink.log(Level::Warn, None, "", event);
        } else if self.interceptor.is_sampled() {
            sink.log(Level::Info, None, "", event);
        }
    }

    fn apply_and_count(&mut self) {
        self.interceptor.wide_context.apply_context(&mut self.event);
        record_request(&self.interceptor.ctx, &self.handler, &self.method, &self.event);
    }

    fn elapsed(&self) -> i64 {
        self.interceptor.ctx.clock.now().millis() - self.started.millis()
    }

    fn message(&self) -> &str {
        self.event.get("_msg").and_then(JsValue::as_str).unwrap_or_default()
    }

    fn append_message(&mut self, suffix: &str) {
        let message = format!("{}{suffix}", self.message());
        self.event.insert("_msg", message);
    }
}

fn is_slow(event: &JsObject) -> bool {
    event.get("duration_ms").and_then(JsValue::as_f64).is_some_and(|duration| duration > SLOW_MS)
}

fn random_unit(ctx: &Ctx) -> f64 {
    let mut bytes = [0; 8];
    ctx.random.fill(&mut bytes);
    (u64::from_le_bytes(bytes) >> 11) as f64 / (1_u64 << 53) as f64
}
