use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use component::{
    AbortSignal, BoxFuture, ChildProcess, Clock, Ctx, EnvSource, Error, HttpClient, HttpRequest, HttpResponse,
    Interval, Os, ProcessCommand, Processes, Random, Result, Tasks,
};
use js_compat::{JsDate, JsObject, JsValue};
use telemetry::{Output, Telemetry};

#[derive(Clone, Default)]
pub struct MapEnv(pub JsObject);

impl EnvSource for MapEnv {
    fn get(&self, name: &str) -> JsValue {
        self.0.get(name).cloned().unwrap_or_default()
    }
}

pub fn environment(scenario: &JsValue, origin: &str) -> MapEnv {
    let entries = scenario.get("env").and_then(JsValue::as_object).unwrap().iter();
    MapEnv(entries.map(|(name, value)| (name, value.as_str().unwrap().replace("{origin}", origin))).collect())
}

#[derive(Default)]
pub struct Recorder {
    stdout: Mutex<String>,
    stderr: Mutex<String>,
}

impl Recorder {
    pub fn texts(&self) -> (String, String) {
        (self.stdout.lock().unwrap().clone(), self.stderr.lock().unwrap().clone())
    }
}

impl Output for Recorder {
    fn stdout(&self, text: &str) {
        self.stdout.lock().unwrap().push_str(text);
    }

    fn stderr(&self, text: &str) {
        self.stderr.lock().unwrap().push_str(text);
    }
}

struct Host;

#[async_trait]
impl Clock for Host {
    fn now(&self) -> JsDate {
        let elapsed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap();
        JsDate(elapsed.as_millis() as i64)
    }

    async fn sleep(&self, duration: Duration) {
        tokio::time::sleep(duration).await;
    }

    fn interval(&self, _period: Duration) -> Box<dyn Interval> {
        panic!("telemetry never starts intervals through the host")
    }

    fn timeout_signal(&self, _duration: Duration) -> AbortSignal {
        panic!("telemetry never creates abort signals")
    }
}

#[async_trait]
impl HttpClient for Host {
    async fn send(&self, _request: HttpRequest) -> Result<HttpResponse> {
        Err(Error::plain("no network"))
    }
}

impl Os for Host {
    fn time_zone(&self) -> String {
        "UTC".to_owned()
    }

    fn available_parallelism(&self) -> usize {
        1
    }

    fn hostname(&self) -> String {
        telemetry::hostname()
    }
}

impl Random for Host {
    fn fill(&self, buffer: &mut [u8]) {
        fastrand::fill(buffer);
    }
}

impl Tasks for Host {
    fn spawn(&self, task: BoxFuture<'static, ()>) {
        tokio::spawn(task);
    }
}

impl Processes for Host {
    fn spawn(&self, _command: ProcessCommand) -> Result<Box<dyn ChildProcess>> {
        Err(Error::plain("no processes"))
    }
}

pub fn context(env: MapEnv, telemetry: &Telemetry) -> Ctx {
    let host = Arc::new(Host);
    Ctx {
        clock: host.clone(),
        env: Arc::new(env),
        http: host.clone(),
        log: telemetry.logger(),
        metrics: telemetry.metrics(),
        os: host.clone(),
        random: host.clone(),
        tasks: host.clone(),
        processes: host,
    }
}
