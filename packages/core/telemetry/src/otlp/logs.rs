use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use component::{EnvSource, Fields, Level};
use js_compat::{JsValue, deeper, to_number};
use tokio::runtime::Handle;
use tokio::sync::Notify;
use tokio::time::{Instant, sleep_until, timeout};

use super::exporter::{ExportError, OtlpExporter};
use super::proto::{Writer, int64_bits};
use crate::diag::Diag;
use crate::env;

const MAX_BATCH: usize = 512;
const MAX_QUEUE: usize = 2048;
const SCHEDULED_DELAY: Duration = Duration::from_secs(5);
const EXPORT_TIMEOUT: Duration = Duration::from_secs(30);
const DROPPED_KEYS: [&str; 8] = ["time", "msg", "level", "hostname", "pid", "trace_id", "span_id", "trace_flags"];

pub(crate) struct LogRecord<'a> {
    pub(crate) level: Level,
    pub(crate) time: i64,
    pub(crate) fields: &'a Fields,
    pub(crate) message: Option<&'a str>,
}

#[derive(Clone, Copy)]
pub(crate) struct Limits {
    count: f64,
    value_length: Option<usize>,
}

impl Limits {
    pub(crate) fn from_env(source: &dyn EnvSource) -> Self {
        let limit = |name: &str| {
            [format!("OTEL_LOGRECORD_{name}"), format!("OTEL_{name}")]
                .iter()
                .find_map(|name| env::number(source, name).filter(|limit| *limit > 0.0))
        };
        Self {
            count: limit("ATTRIBUTE_COUNT_LIMIT").unwrap_or(128.0),
            value_length: limit("ATTRIBUTE_VALUE_LENGTH_LIMIT")
                .filter(|length| length.is_finite())
                .map(|length| length as usize),
        }
    }
}

impl LogRecord<'_> {
    fn encode(&self, limits: Limits) -> Vec<u8> {
        let mut writer = Writer::default();
        let nanos = self.timestamp();
        let (severity, text) = severity(self.level);
        writer.fixed64(1, nanos);
        writer.uint(2, severity);
        writer.string(3, text);
        writer.message(5, |writer| match (self.message, self.fields.get("msg")) {
            (Some(message), _) => writer.string(1, message),
            (None, Some(body)) => writer.any_value(body, None),
            (None, None) => {}
        });
        let dropped = self.write_attributes(&mut writer, limits);
        writer.uint(7, dropped);
        writer.fixed64(11, nanos);
        writer.into_bytes()
    }

    fn write_attributes(&self, writer: &mut Writer, limits: Limits) -> u64 {
        let (mut written, mut dropped) = (0.0, 0);
        let mut write = |key: &str, value: &JsValue| {
            if written >= limits.count {
                dropped += 1;
                return;
            }
            written += 1.0;
            writer.key_value(6, key, value, limits.value_length);
        };
        let kept =
            |key: &str, value: &JsValue| !key.is_empty() && !value.is_undefined() && !DROPPED_KEYS.contains(&key);
        for (key, value) in self.fields.iter().filter(|(key, value)| kept(key, value)) {
            write(key, value);
        }
        if let Some(time) = self.fields.get("time").filter(|time| !time.is_undefined() && coerce_time(time).is_nan()) {
            write("time", time);
        }
        dropped
    }

    fn timestamp(&self) -> u64 {
        let millis = match self.fields.get("time").map(coerce_time) {
            Some(millis) if !millis.is_nan() => millis,
            _ => return self.time as u64 * 1_000_000,
        };
        let seconds = int64_bits((millis / 1000.0).trunc());
        let nanos = int64_bits(((millis % 1000.0) * 1e6).round());
        seconds.wrapping_mul(1_000_000_000).wrapping_add(nanos)
    }
}

fn coerce_time(time: &JsValue) -> f64 {
    match time {
        JsValue::Undefined | JsValue::Object(_) | JsValue::Date(_) => f64::NAN,
        JsValue::Null => 0.0,
        JsValue::Number(millis) => {
            if millis.is_finite() {
                *millis
            } else {
                0.0
            }
        }
        JsValue::Bool(value) => f64::from(u8::from(*value)),
        JsValue::String(text) => to_number(text),
        JsValue::Array(values) => match &values[..] {
            [] => 0.0,
            [value] if value.is_nullish() => 0.0,
            [value @ (JsValue::Number(_) | JsValue::String(_) | JsValue::Array(_))] => deeper(|| coerce_time(value)),
            _ => f64::NAN,
        },
    }
}

fn severity(level: Level) -> (u64, &'static str) {
    match level {
        Level::Trace => (1, "trace"),
        Level::Debug => (5, "debug"),
        Level::Info => (9, "info"),
        Level::Warn => (13, "warn"),
        Level::Error => (17, "error"),
        Level::Fatal => (21, "fatal"),
    }
}

fn encode_request<'a>(resource: &[u8], records: impl IntoIterator<Item = &'a Vec<u8>>) -> Vec<u8> {
    let mut writer = Writer::default();
    writer.message(1, |writer| {
        writer.bytes(1, resource);
        writer.message(2, |writer| {
            writer.message(1, |writer| {
                writer.string(1, "@opentelemetry/instrumentation-pino");
                writer.string(2, "0.57.0");
            });
            for record in records {
                writer.bytes(2, record);
            }
        });
    });
    writer.into_bytes()
}

pub(crate) struct LogProcessor {
    exporter: Arc<OtlpExporter>,
    resource: Arc<[u8]>,
    limits: Limits,
    diag: Diag,
    runtime: Handle,
    queue: Option<Queue>,
    stopped: AtomicBool,
}

#[derive(Default)]
struct Queue {
    records: Mutex<VecDeque<Vec<u8>>>,
    changed: Notify,
    exporting: tokio::sync::Mutex<()>,
}

impl Queue {
    fn lock(&self) -> MutexGuard<'_, VecDeque<Vec<u8>>> {
        self.records.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn awaits_first_batch(&self, size: usize) -> bool {
        size < MAX_QUEUE + MAX_BATCH && self.exporting.try_lock().is_ok()
    }

    fn take_batch(&self) -> Vec<Vec<u8>> {
        let mut records = self.lock();
        let size = records.len().min(MAX_BATCH);
        records.drain(..size).collect()
    }

    async fn batch_due(&self) {
        loop {
            while self.lock().is_empty() {
                self.changed.notified().await;
            }
            let deadline = Instant::now() + SCHEDULED_DELAY;
            loop {
                match self.lock().len() {
                    0 => break,
                    MAX_BATCH.. => return,
                    _ => {}
                }
                tokio::select! {
                    () = sleep_until(deadline) => return,
                    () = self.changed.notified() => {}
                }
            }
        }
    }
}

impl LogProcessor {
    pub(crate) fn start(
        exporter: Arc<OtlpExporter>,
        resource: Arc<[u8]>,
        limits: Limits,
        diag: Diag,
        batched: bool,
    ) -> Arc<Self> {
        let processor = Arc::new(Self {
            exporter,
            resource,
            limits,
            diag,
            runtime: Handle::current(),
            queue: batched.then(Queue::default),
            stopped: AtomicBool::new(false),
        });
        if batched {
            let worker = processor.clone();
            processor.runtime.spawn(async move {
                while let Some(queue) = &worker.queue {
                    queue.batch_due().await;
                    let _exporting = queue.exporting.lock().await;
                    worker.export(&queue.take_batch()).await;
                }
            });
        }
        processor
    }

    pub(crate) fn emit(self: &Arc<Self>, record: &LogRecord<'_>) {
        if self.stopped.load(Ordering::Relaxed) {
            return;
        }
        let Some(queue) = &self.queue else {
            let body = encode_request(&self.resource, [&record.encode(self.limits)]);
            let processor = self.clone();
            let export = self.exporter.begin(body.into());
            self.runtime.spawn(async move {
                if let Err(error) = export.await {
                    processor.diag.exception(&error);
                }
            });
            return;
        };
        let mut records = queue.lock();
        if records.len() >= MAX_QUEUE && !queue.awaits_first_batch(records.len()) {
            return;
        }
        records.push_back(record.encode(self.limits));
        let size = records.len();
        drop(records);
        if size == 1 || size >= MAX_BATCH {
            queue.changed.notify_one();
        }
    }

    async fn export(&self, records: &[Vec<u8>]) {
        if records.is_empty() {
            return;
        }
        let export = self.exporter.begin(encode_request(&self.resource, records).into());
        let outcome = timeout(EXPORT_TIMEOUT, export).await.unwrap_or_else(|_| Err(ExportError::new("Timeout")));
        if let Err(error) = outcome {
            self.diag.exception(&error);
        }
    }

    pub(crate) async fn shutdown(&self) {
        self.stopped.store(true, Ordering::Relaxed);
        if let Some(queue) = &self.queue {
            let _exporting = queue.exporting.lock().await;
            loop {
                let batch = queue.take_batch();
                if batch.is_empty() {
                    break;
                }
                self.export(&batch).await;
            }
        }
        self.exporter.wait_idle().await;
    }
}
