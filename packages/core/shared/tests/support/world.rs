use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use component::{
    AbortSignal, BoxFuture, ChildProcess, Clock, Ctx, EnvSource, Error, Fields, HttpClient, HttpRequest, HttpResponse,
    Interval, Level, LogSink, MetricKind, Metrics, Os, ProcessCommand, Processes, Random, Result, Tasks,
};
use js_compat::{JsDate, JsObject, JsValue};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AbortAt {
    Sleep(usize),
    Fetch(usize),
    Log(usize),
}

#[derive(Default)]
pub struct World {
    pub now: AtomicI64,
    pub variables: Mutex<HashMap<String, String>>,
    pub responses: Mutex<VecDeque<Result<HttpResponse>>>,
    pub trace: Mutex<Vec<JsValue>>,
    pub abort: Mutex<Option<(AbortAt, AbortSignal)>>,
}

impl World {
    pub fn at(now: i64) -> Arc<Self> {
        Arc::new(Self { now: now.into(), ..Self::default() })
    }

    pub fn ctx(self: &Arc<Self>) -> Ctx {
        Ctx {
            clock: self.clone(),
            env: self.clone(),
            http: self.clone(),
            log: self.clone(),
            metrics: self.clone(),
            os: self.clone(),
            random: self.clone(),
            tasks: self.clone(),
            processes: self.clone(),
        }
    }

    fn record(&self, kind: &str, details: impl Into<JsValue>) -> usize {
        let mut trace = self.trace.lock().unwrap();
        let earlier = trace.iter().filter(|entry| entry.as_array().unwrap()[0].as_str() == Some(kind)).count();
        trace.push(vec![JsValue::from(kind), details.into()].into());
        earlier
    }

    fn abort_if(&self, moment: AbortAt) {
        let planned = self.abort.lock().unwrap().clone();
        if let Some((_, signal)) = planned.filter(|(at, _)| *at == moment) {
            signal.abort(Error::aborted());
        }
    }
}

#[async_trait]
impl Clock for World {
    fn now(&self) -> JsDate {
        JsDate(self.now.load(Ordering::Relaxed))
    }

    async fn sleep(&self, duration: Duration) {
        let millis = i64::try_from(duration.as_millis()).unwrap();
        let earlier = self.record("sleep", millis as f64);
        self.abort_if(AbortAt::Sleep(earlier));
        tokio::task::yield_now().await;
        self.now.fetch_add(millis, Ordering::Relaxed);
    }

    fn interval(&self, _: Duration) -> Box<dyn Interval> {
        unreachable!()
    }

    fn timeout_signal(&self, _: Duration) -> AbortSignal {
        unreachable!()
    }
}

impl EnvSource for World {
    fn get(&self, name: &str) -> JsValue {
        self.variables.lock().unwrap().get(name).map_or(JsValue::Undefined, |value| value.as_str().into())
    }
}

#[async_trait]
impl HttpClient for World {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse> {
        let headers: JsObject = request.headers.into_iter().collect();
        let details = JsObject::new()
            .with("method", request.method)
            .with("url", request.url)
            .with("headers", headers)
            .with("body", String::from_utf8(request.body.unwrap_or_default().to_vec()).unwrap());
        let earlier = self.record("fetch", details);
        self.abort_if(AbortAt::Fetch(earlier));
        if let Some(signal) = &request.signal {
            signal.throw_if_aborted()?;
        }
        self.responses.lock().unwrap().pop_front().unwrap()
    }
}

impl LogSink for World {
    fn log(&self, level: Level, _: Option<&str>, message: &str, fields: Fields) {
        let fields = match fields.get("err") {
            Some(error) => {
                let kept = |key: &str| error.get(key).cloned().unwrap_or_default();
                JsObject::new()
                    .with("type", kept("type"))
                    .with("message", kept("message"))
                    .with("status", kept("status"))
            }
            None => fields,
        };
        let details: Vec<JsValue> = vec![format!("{level:?}").to_lowercase().into(), fields.into(), message.into()];
        let earlier = self.record("log", details);
        self.abort_if(AbortAt::Log(earlier));
    }
}

impl Metrics for World {
    fn record(&self, _: MetricKind, _: &str, _: Option<&str>, _: f64, _: Fields) {
        unreachable!()
    }
}

impl Os for World {
    fn time_zone(&self) -> String {
        unreachable!()
    }

    fn available_parallelism(&self) -> usize {
        unreachable!()
    }

    fn hostname(&self) -> String {
        unreachable!()
    }
}

impl Random for World {
    fn fill(&self, buffer: &mut [u8]) {
        aws_lc_rs::rand::fill(buffer).unwrap();
    }
}

impl Tasks for World {
    fn spawn(&self, _: BoxFuture<'static, ()>) {
        unreachable!()
    }
}

impl Processes for World {
    fn spawn(&self, _: ProcessCommand) -> Result<Box<dyn ChildProcess>> {
        unreachable!()
    }
}
