use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use bytes::Bytes;
use js_compat::{JsDate, JsObject, JsValue};

use crate::{Error, Result};

pub type Fields = JsObject;

#[derive(Clone)]
pub struct Ctx {
    pub clock: Arc<dyn Clock>,
    pub env: Arc<dyn EnvSource>,
    pub http: Arc<dyn HttpClient>,
    pub log: Arc<dyn LogSink>,
    pub metrics: Arc<dyn Metrics>,
    pub os: Arc<dyn Os>,
}

#[async_trait]
pub trait Clock: Send + Sync {
    fn now(&self) -> JsDate;
    async fn sleep(&self, duration: Duration);
    fn timeout_signal(&self, duration: Duration) -> AbortSignal;
}

pub trait EnvSource: Send + Sync {
    fn get(&self, name: &str) -> JsValue;
}

#[derive(Clone, Debug)]
pub struct HttpRequest {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Bytes>,
    pub signal: Option<AbortSignal>,
    pub follow_redirects: bool,
}

#[derive(Clone, Debug)]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Bytes,
}

#[async_trait]
pub trait HttpClient: Send + Sync {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    Trace,
    Debug,
    Info,
    Warn,
    Error,
    Fatal,
}

pub trait LogSink: Send + Sync {
    fn log(&self, level: Level, context: Option<&str>, message: &str, fields: Fields);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MetricKind {
    Counter,
    Gauge,
    Histogram,
}

pub trait Metrics: Send + Sync {
    fn record(&self, kind: MetricKind, name: &str, description: Option<&str>, value: f64, attributes: Fields);
}

pub trait Os: Send + Sync {
    fn time_zone(&self) -> String;
    fn available_parallelism(&self) -> usize;
    fn hostname(&self) -> String;
}

#[derive(Clone, Default)]
pub struct AbortSignal {
    token: tokio_util::sync::CancellationToken,
    reason: Arc<std::sync::OnceLock<Error>>,
}

impl AbortSignal {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn abort(&self, reason: Error) {
        let _ = self.reason.set(reason);
        self.token.cancel();
    }

    pub fn aborted(&self) -> bool {
        self.token.is_cancelled()
    }

    pub fn reason(&self) -> Option<Error> {
        self.reason.get().cloned()
    }

    pub async fn cancelled(&self) {
        self.token.cancelled().await;
    }

    pub async fn race<T>(&self, work: impl Future<Output = Result<T>>) -> Result<T> {
        tokio::select! {
            biased;
            () = self.cancelled() => Err(self.reason().unwrap_or_else(|| Error::new("AbortError", "This operation was aborted"))),
            outcome = work => outcome,
        }
    }
}

impl std::fmt::Debug for AbortSignal {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("AbortSignal").field("aborted", &self.aborted()).finish()
    }
}
