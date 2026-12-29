use std::sync::{Arc, LazyLock};
use std::time::Duration;

use async_trait::async_trait;
use component::{
    AbortSignal, BoxFuture, Clock, Ctx, EnvSource, Error, Fields, FromJs, HttpClient, HttpRequest, HttpResponse,
    Interval, Level, LogSink, MetricKind, Metrics, OpenResponse, Os, Random, Result, Tasks, ToJs,
};
use host::NativeHttp;
use js_compat::{JsDate, JsObject, JsValue};
use tokio::sync::mpsc;

use crate::processes::JsProcesses;
use crate::world::World;

pub fn ctx() -> Ctx {
    Ctx {
        clock: Arc::new(JsClock),
        env: Arc::new(JsEnv),
        http: Arc::new(JsHttp),
        log: Arc::new(JsLog),
        metrics: Arc::new(JsMetrics),
        os: Arc::new(JsOs),
        random: Arc::new(NativeRandom),
        tasks: Arc::new(JsTasks),
        processes: Arc::new(JsProcesses),
    }
}

pub fn host_if_present(work: impl FnOnce(&World)) {
    if component::bridge::active() {
        work(&World::current());
    }
}

struct JsClock;

fn millis(duration: Duration) -> JsValue {
    JsValue::Number(duration.as_micros() as f64 / 1000.0)
}

struct ClearOnDrop {
    operation: &'static str,
    id: u64,
}

impl Drop for ClearOnDrop {
    fn drop(&mut self) {
        host_if_present(|world| world.unsubscribe(self.operation, self.id));
    }
}

#[async_trait]
impl Clock for JsClock {
    fn now(&self) -> JsDate {
        match World::current().ask("now", &JsValue::Undefined) {
            JsValue::Number(now) => JsDate(now as i64),
            _ => JsDate(i64::MAX),
        }
    }

    fn monotonic(&self) -> f64 {
        World::current().ask("monotonic", &JsValue::Undefined).as_f64().unwrap_or(f64::NAN)
    }

    async fn sleep(&self, duration: Duration) {
        let (id, mut fired, _) = World::current().subscribe("timer", &millis(duration));
        let _clear = ClearOnDrop { operation: "timer.clear", id };
        fired.recv().await;
    }

    fn interval(&self, period: Duration) -> Box<dyn Interval> {
        let (id, ticks, _) = World::current().subscribe("interval", &millis(period));
        Box::new(JsInterval { ticks, _clear: ClearOnDrop { operation: "interval.clear", id } })
    }

    fn timeout_signal(&self, duration: Duration) -> AbortSignal {
        let signal = World::current().ask("signal.timeout", &millis(duration));
        component::bridge::unwind(AbortSignal::from_js(signal))
    }
}

struct JsInterval {
    ticks: mpsc::UnboundedReceiver<JsValue>,
    _clear: ClearOnDrop,
}

#[async_trait]
impl Interval for JsInterval {
    async fn tick(&mut self) {
        self.ticks.recv().await;
    }
}

struct JsEnv;

impl EnvSource for JsEnv {
    fn get(&self, name: &str) -> JsValue {
        World::current().ask("env", &name.into())
    }
}

/// Set by a spec that compares the HTTP client of production with `fetch`.
const NATIVE_HTTP: &str = "TESTBRIDGE_NATIVE_HTTP";

struct JsHttp;

#[async_trait]
impl HttpClient for JsHttp {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse> {
        self.open(request).await?.read().await
    }

    async fn open(&self, request: HttpRequest) -> Result<OpenResponse> {
        static NATIVE: LazyLock<NativeHttp> = LazyLock::new(|| NativeHttp::new().loopback_only());
        if JsEnv.get(NATIVE_HTTP).as_str().is_some() {
            return NATIVE.open(request).await;
        }
        let pending = World::current().request("fetch", &fetch_payload(&request));
        read_response(&pending.await?)
    }
}

fn fetch_payload(request: &HttpRequest) -> JsValue {
    let mut init = JsObject::new().with("method", request.method);
    if !request.headers.is_empty() {
        let headers = request.headers.iter().map(|(name, value)| (name.as_str(), value.as_str()));
        init.insert("headers", headers.collect::<JsObject>());
    }
    if let Some(body) = &request.body {
        let body = std::str::from_utf8(body).map_or_else(|_| body.to_js(), JsValue::from);
        init.insert("body", body);
    }
    if let Some(signal) = &request.signal {
        init.insert("signal", signal.to_js());
    }
    if !request.follow_redirects {
        init.insert("redirect", "manual");
    }
    JsObject::new().with("url", request.url.as_str()).with("init", init).into()
}

fn read_response(response: &JsValue) -> Result<OpenResponse> {
    let text = |name: &str| response.get(name).and_then(JsValue::as_str).unwrap_or_default().to_owned();
    let headers = response.get("headers").cloned().unwrap_or(JsValue::Array(vec![].into()));
    let status = response.get("status").and_then(JsValue::as_f64);
    let reference = response.get("reference").cloned().unwrap_or_default();
    let body = async move {
        let pending = World::current().request("fetch.body", &reference);
        FromJs::from_js(pending.await?)
    };
    Ok(OpenResponse {
        status: status.ok_or_else(|| Error::type_error("fetch resolved without a status"))? as u16,
        status_text: text("statusText"),
        url: text("url"),
        headers: Vec::from_js(headers)?,
        body: Box::pin(body),
    })
}

struct JsLog;

impl LogSink for JsLog {
    fn log(&self, level: Level, context: Option<&str>, message: &str, fields: Fields) {
        let level = match level {
            Level::Trace => "trace",
            Level::Debug => "debug",
            Level::Info => "info",
            Level::Warn => "warn",
            Level::Error => "error",
            Level::Fatal => "fatal",
        };
        let context = context.map_or(JsValue::Undefined, JsValue::from);
        World::current()
            .ask("log", &JsValue::Array(vec![level.into(), context, message.into(), JsValue::Object(fields)].into()));
    }
}

struct JsMetrics;

impl Metrics for JsMetrics {
    fn record(&self, kind: MetricKind, name: &str, description: Option<&str>, value: f64, attributes: Fields) {
        let kind = match kind {
            MetricKind::Counter => "counter",
            MetricKind::Gauge => "gauge",
            MetricKind::Histogram => "histogram",
        };
        let description = description.map_or(JsValue::Undefined, JsValue::from);
        let attributes = JsValue::Object(attributes);
        World::current().ask(
            "metric",
            &JsValue::Array(vec![kind.into(), name.into(), description, value.into(), attributes].into()),
        );
    }
}

struct JsOs;

impl JsOs {
    fn text(operation: &str) -> String {
        World::current().ask(operation, &JsValue::Undefined).as_str().unwrap_or_default().to_owned()
    }
}

impl Os for JsOs {
    fn time_zone(&self) -> String {
        Self::text("os.timeZone")
    }

    fn available_parallelism(&self) -> usize {
        World::current().ask("os.parallelism", &JsValue::Undefined).as_f64().unwrap_or(1.0) as usize
    }

    fn hostname(&self) -> String {
        Self::text("os.hostname")
    }
}

struct NativeRandom;

impl Random for NativeRandom {
    fn fill(&self, buffer: &mut [u8]) {
        getrandom::fill(buffer).expect("the system has a random source");
    }
}

struct JsTasks;

impl Tasks for JsTasks {
    fn spawn(&self, task: BoxFuture<'static, ()>) {
        World::current().spawn(task);
    }
}
