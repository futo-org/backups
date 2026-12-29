use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use component::{Fields, MetricKind, Metrics};
use indexmap::IndexMap;
use js_compat::{JsObject, JsValue, stringify};

use crate::now_millis;
use crate::otlp::proto::Writer;

const CARDINALITY_LIMIT: usize = 20_000 - 1;
const CUMULATIVE: u64 = 2;
const BOUNDARIES: [f64; 15] =
    [0.0, 5.0, 10.0, 25.0, 50.0, 75.0, 100.0, 250.0, 500.0, 750.0, 1000.0, 2500.0, 5000.0, 7500.0, 10_000.0];

#[derive(Default)]
pub struct MetricRegistry {
    disabled: bool,
    registry: Mutex<Registry>,
}

#[derive(Default)]
struct Registry {
    by_name: HashMap<String, Arc<Instrument>>,
    ordered: Vec<Arc<Instrument>>,
}

impl MetricRegistry {
    pub(crate) fn new(disabled: bool) -> Self {
        Self { disabled, registry: Mutex::default() }
    }

    pub fn get_counter(&self, name: &str, description: Option<&str>) -> Arc<Instrument> {
        self.get_or_create(MetricKind::Counter, name, description)
    }

    pub fn get_gauge(&self, name: &str, description: Option<&str>) -> Arc<Instrument> {
        self.get_or_create(MetricKind::Gauge, name, description)
    }

    pub fn get_histogram(&self, name: &str, description: Option<&str>) -> Arc<Instrument> {
        self.get_or_create(MetricKind::Histogram, name, description)
    }

    fn get_or_create(&self, kind: MetricKind, name: &str, description: Option<&str>) -> Arc<Instrument> {
        let mut registry = self.lock();
        if let Some(instrument) = registry.by_name.get(name) {
            return instrument.clone();
        }
        let instrument = Arc::new(Instrument {
            name: name.to_owned(),
            description: description.unwrap_or_default().to_owned(),
            kind,
            disabled: self.disabled,
            series: Mutex::default(),
        });
        registry.by_name.insert(name.to_owned(), instrument.clone());
        registry.ordered.push(instrument.clone());
        instrument
    }

    pub(crate) fn collect(&self, resource: &[u8]) -> Option<Vec<u8>> {
        let instruments = self.lock().ordered.clone();
        let now = now_millis();
        let mut metrics = Writer::default();
        for instrument in instruments {
            instrument.collect(&mut metrics, now);
        }
        if metrics.len() == 0 {
            return None;
        }
        let metrics = metrics.into_bytes();
        let mut writer = Writer::default();
        writer.message(1, |writer| {
            writer.bytes(1, resource);
            writer.message(2, |writer| {
                writer.message(1, |writer| {
                    writer.string(1, "nestjs-otel");
                    writer.string(2, "");
                });
                writer.raw(&metrics);
            });
        });
        Some(writer.into_bytes())
    }

    fn lock(&self) -> MutexGuard<'_, Registry> {
        self.registry.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Metrics for MetricRegistry {
    fn record(&self, kind: MetricKind, name: &str, description: Option<&str>, value: f64, attributes: Fields) {
        self.get_or_create(kind, name, description).record(value, &attributes);
    }
}

pub struct Instrument {
    name: String,
    description: String,
    kind: MetricKind,
    disabled: bool,
    series: Mutex<Series>,
}

#[derive(Default)]
struct Series {
    interval: u64,
    recorded: usize,
    points: IndexMap<Vec<u8>, Point>,
}

struct Point {
    attributes: Vec<u8>,
    start: i64,
    interval: u64,
    value: Aggregate,
}

enum Aggregate {
    Sum { total: f64, delta: f64 },
    LastValue { reported: Option<(f64, i64)>, latest: (f64, i64) },
    Histogram(Box<Histogram>),
}

#[derive(Default)]
struct Histogram {
    total: Buckets,
    delta: Buckets,
}

struct Buckets {
    counts: [f64; BOUNDARIES.len() + 1],
    count: f64,
    sum: f64,
    range: Option<(f64, f64)>,
}

impl Default for Buckets {
    fn default() -> Self {
        Self { counts: [0.0; BOUNDARIES.len() + 1], count: 0.0, sum: 0.0, range: None }
    }
}

impl Instrument {
    pub fn record(&self, value: f64, attributes: &JsObject) {
        if self.disabled || (value < 0.0 && self.kind != MetricKind::Gauge) {
            return;
        }
        let now = now_millis();
        let mut series = self.series.lock().unwrap_or_else(PoisonError::into_inner);
        let key = attribute_key(attributes);
        if !series.record(&key, value, now) {
            series.insert(key, attributes, self.kind, value, now);
        }
    }

    fn collect(&self, writer: &mut Writer, now: i64) {
        let mut series = self.series.lock().unwrap_or_else(PoisonError::into_inner);
        series.interval += 1;
        series.recorded = 0;
        if series.points.is_empty() {
            return;
        }
        let mut write_points = |writer: &mut Writer| {
            for point in series.points.values_mut() {
                point.value.merge();
                writer.message(1, |writer| point.encode(writer, now));
            }
        };
        writer.message(2, |writer| {
            writer.string(1, &self.name);
            writer.string(2, &self.description);
            writer.string(3, "");
            match self.kind {
                MetricKind::Gauge => writer.message(5, write_points),
                MetricKind::Counter => writer.message(7, |writer| {
                    write_points(writer);
                    writer.uint(2, CUMULATIVE);
                    writer.uint(3, 1);
                }),
                MetricKind::Histogram => writer.message(9, |writer| {
                    write_points(writer);
                    writer.uint(2, CUMULATIVE);
                }),
            }
        });
    }
}

impl Series {
    fn record(&mut self, key: &[u8], value: f64, now: i64) -> bool {
        let has_room = self.recorded < CARDINALITY_LIMIT;
        let Some(point) = self.points.get_mut(key) else { return false };
        if point.interval != self.interval {
            if !has_room {
                return false;
            }
            point.interval = self.interval;
            self.recorded += 1;
        }
        point.value.record(value, now);
        true
    }

    fn insert(&mut self, key: Vec<u8>, attributes: &JsObject, kind: MetricKind, value: f64, now: i64) {
        if self.recorded < CARDINALITY_LIMIT {
            self.push(key, attributes, kind, now).record(value, now);
            return;
        }
        let overflow = JsObject::new().with("otel.metric.overflow", true);
        let key = attribute_key(&overflow);
        match self.points.get_mut(&key) {
            Some(point) => {
                if point.interval != self.interval {
                    point.interval = self.interval;
                    self.recorded += 1;
                }
                point.value.record(value, now);
            }
            None => self.push(key, &overflow, kind, now).record(value, now),
        }
    }

    fn push(&mut self, key: Vec<u8>, attributes: &JsObject, kind: MetricKind, now: i64) -> &mut Aggregate {
        self.recorded += 1;
        let value = match kind {
            MetricKind::Counter => Aggregate::Sum { total: 0.0, delta: 0.0 },
            MetricKind::Gauge => Aggregate::LastValue { reported: None, latest: (0.0, 0) },
            MetricKind::Histogram => Aggregate::Histogram(Box::default()),
        };
        let field = if kind == MetricKind::Histogram { 9 } else { 7 };
        let mut encoded = Writer::default();
        for (key, value) in attributes.iter() {
            encoded.key_value(field, key, value, None);
        }
        let point = Point { attributes: encoded.into_bytes(), start: now, interval: self.interval, value };
        &mut self.points.entry(key).insert_entry(point).into_mut().value
    }
}

impl Point {
    fn encode(&self, writer: &mut Writer, now: i64) {
        writer.fixed64(2, nanos(self.start));
        writer.fixed64(3, nanos(now));
        match &self.value {
            Aggregate::Sum { total, .. } => writer.double(4, *total),
            Aggregate::LastValue { latest, .. } => writer.double(4, latest.0),
            Aggregate::Histogram(histogram) => {
                let total = &histogram.total;
                writer.fixed64(4, total.count as u64);
                writer.double(5, total.sum);
                writer.packed_fixed64(6, total.counts.iter().map(|count| *count as u64));
                writer.packed_fixed64(7, BOUNDARIES.iter().map(|boundary| boundary.to_bits()));
            }
        }
        writer.raw(&self.attributes);
        if let Aggregate::Histogram(histogram) = &self.value
            && let Some((minimum, maximum)) = histogram.total.range
        {
            writer.double(11, minimum);
            writer.double(12, maximum);
        }
    }
}

impl Aggregate {
    fn record(&mut self, value: f64, now: i64) {
        match self {
            Self::Sum { delta, .. } => *delta += value,
            Self::LastValue { latest, .. } => *latest = (value, now),
            Self::Histogram(histogram) => histogram.delta.record(value),
        }
    }

    fn merge(&mut self) {
        match self {
            Self::Sum { total, delta } => *total += std::mem::take(delta),
            Self::LastValue { reported, latest } => {
                if let Some(reported) = reported.filter(|reported| reported.1 > latest.1) {
                    *latest = reported;
                }
                *reported = Some(*latest);
            }
            Self::Histogram(histogram) => {
                let delta = std::mem::take(&mut histogram.delta);
                histogram.total.merge(&delta);
            }
        }
    }
}

impl Buckets {
    fn record(&mut self, value: f64) {
        if value.is_nan() {
            return;
        }
        self.count += 1.0;
        self.sum += value;
        self.range = Some(self.range.map_or((value, value), |(low, high)| (low.min(value), high.max(value))));
        self.counts[BOUNDARIES.partition_point(|boundary| *boundary < value)] += 1.0;
    }

    fn merge(&mut self, delta: &Self) {
        for (total, count) in self.counts.iter_mut().zip(delta.counts) {
            *total += count;
        }
        self.count += delta.count;
        self.sum += delta.sum;
        self.range = match (self.range, delta.range) {
            (Some((low, high)), Some((delta_low, delta_high))) => Some((low.min(delta_low), high.max(delta_high))),
            (total, delta) => total.or(delta),
        };
    }
}

fn nanos(millis: i64) -> u64 {
    millis as u64 * 1_000_000
}

fn attribute_key(attributes: &JsObject) -> Vec<u8> {
    let mut entries: Vec<_> = attributes.iter().collect();
    entries.sort_unstable_by_key(|(key, _)| *key);
    let mut out = Vec::with_capacity(entries.len() * 48);
    for (key, value) in entries {
        write_text(&mut out, b'k', key);
        match value {
            JsValue::String(value) => write_text(&mut out, b's', value),
            JsValue::Number(value) if value.is_finite() => {
                out.push(b'n');
                out.extend_from_slice(&(value + 0.0).to_le_bytes());
            }
            other => write_text(&mut out, b'j', stringify(other).as_deref().unwrap_or("null")),
        }
    }
    out
}

fn write_text(out: &mut Vec<u8>, tag: u8, text: &str) {
    out.push(tag);
    out.extend_from_slice(&(text.len() as u64).to_le_bytes());
    out.extend_from_slice(text.as_bytes());
}
