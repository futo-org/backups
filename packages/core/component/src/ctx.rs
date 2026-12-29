use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use bytes::Bytes;
use js_compat::{JsDate, JsObject, JsValue};

use crate::{AbortSignal, BoxFuture, Result};

pub type Fields = JsObject;

#[derive(Clone)]
pub struct Ctx {
    pub clock: Arc<dyn Clock>,
    pub env: Arc<dyn EnvSource>,
    pub http: Arc<dyn HttpClient>,
    pub log: Arc<dyn LogSink>,
    pub metrics: Arc<dyn Metrics>,
    pub os: Arc<dyn Os>,
    pub random: Arc<dyn Random>,
    pub tasks: Arc<dyn Tasks>,
    pub processes: Arc<dyn Processes>,
}

impl Ctx {
    pub fn now(&self) -> JsDate {
        self.clock.now()
    }

    pub fn random_uuid(&self) -> String {
        let mut bytes = [0; 16];
        self.random.fill(&mut bytes);
        uuid::Builder::from_random_bytes(bytes).into_uuid().to_string()
    }

    pub fn spawn(&self, task: impl Future<Output = ()> + Send + 'static) {
        self.tasks.spawn(Box::pin(task));
    }
}

#[async_trait]
pub trait Clock: Send + Sync {
    fn now(&self) -> JsDate;
    /// `performance.now()`. Only a clock that nobody sets, such as that of a test, can keep this default.
    fn monotonic(&self) -> f64 {
        self.now().millis() as f64
    }
    async fn sleep(&self, duration: Duration);
    fn interval(&self, period: Duration) -> Box<dyn Interval>;
    fn timeout_signal(&self, duration: Duration) -> AbortSignal;
}

#[async_trait]
pub trait Interval: Send {
    async fn tick(&mut self);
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

/// What `fetch` resolves with: a body that is slow, broken or cut off matters only to who reads it.
pub struct OpenResponse {
    pub status: u16,
    pub status_text: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: BoxFuture<'static, Result<Bytes>>,
}

impl OpenResponse {
    pub async fn read(self) -> Result<HttpResponse> {
        let Self { status, status_text, url, headers, body } = self;
        Ok(HttpResponse { status, status_text, url, headers, body: body.await? })
    }
}

impl From<HttpResponse> for OpenResponse {
    fn from(response: HttpResponse) -> Self {
        let HttpResponse { status, status_text, url, headers, body } = response;
        Self { status, status_text, url, headers, body: Box::pin(std::future::ready(Ok(body))) }
    }
}

#[async_trait]
pub trait HttpClient: Send + Sync {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse>;

    async fn open(&self, request: HttpRequest) -> Result<OpenResponse> {
        self.send(request).await.map(Into::into)
    }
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

pub trait Random: Send + Sync {
    fn fill(&self, buffer: &mut [u8]);
}

pub trait Tasks: Send + Sync {
    fn spawn(&self, task: BoxFuture<'static, ()>);
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Stdio {
    #[default]
    Pipe,
    Ignore,
    Inherit,
}

#[derive(Clone, Debug, Default)]
pub struct ProcessCommand {
    pub program: String,
    pub arguments: Vec<String>,
    pub environment: Option<Vec<(String, String)>>,
    pub directory: Option<String>,
    pub detached: bool,
    pub stdin: Stdio,
    pub stdout: Stdio,
    pub stderr: Stdio,
}

#[derive(Clone, Debug)]
pub enum ProcessEvent {
    Stdout(Bytes),
    Stderr(Bytes),
    Error(crate::Error),
    Exit { code: Option<i32>, signal: Option<String> },
    Close { code: Option<i32>, signal: Option<String> },
}

pub trait Processes: Send + Sync {
    fn spawn(&self, command: ProcessCommand) -> Result<Box<dyn ChildProcess>>;
}

#[async_trait]
pub trait ChildProcess: Send + Sync {
    fn pid(&self) -> Option<u32>;
    fn kill(&self, signal: &str) -> bool;
    async fn write(&self, chunk: Bytes) -> Result<()>;
    fn end(&self);
    async fn next_event(&mut self) -> Option<ProcessEvent>;
}
