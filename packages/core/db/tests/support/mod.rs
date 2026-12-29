#![allow(clippy::disallowed_methods, dead_code)]

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use component::{AbortSignal, Clock, EnvSource, Error, Interval};
use db::SqlParam;
use js_compat::{JsDate, JsValue, number_to_string};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/tests/fixtures/{name}.jsonl", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(path).unwrap().lines().map(|line| serde_json::from_str(line).unwrap()).collect()
}

pub fn digest(text: &str) -> String {
    Sha256::digest(text).iter().take(8).map(|byte| format!("{byte:02x}")).collect()
}

pub fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

pub fn list(value: &Value) -> &[Value] {
    value.as_array().unwrap()
}

pub fn tag(value: &JsValue) -> Value {
    match value {
        JsValue::Undefined => json!(["undefined"]),
        JsValue::Null => json!(["null"]),
        JsValue::Bool(value) => json!(["boolean", value]),
        JsValue::Number(value) if *value == 0.0 && value.is_sign_negative() => json!(["number", "-0"]),
        JsValue::Number(value) => json!(["number", number_to_string(*value)]),
        JsValue::String(value) => json!(["string", value]),
        JsValue::Date(value) => json!(["date", value.millis()]),
        JsValue::Array(values) => json!(["array", values.iter().map(tag).collect::<Vec<_>>()]),
        JsValue::Object(object) => {
            json!(["object", object.iter().map(|(key, value)| json!([key, tag(value)])).collect::<Vec<_>>()])
        }
    }
}

pub fn param(tagged: &Value) -> SqlParam {
    let value = &tagged[1];
    match text(&tagged[0]) {
        "null" => SqlParam::Null,
        "text" => text(value).into(),
        "number" => js_compat_number(text(value)).into(),
        "bool" => value.as_bool().unwrap().into(),
        "date" => JsDate(value.as_i64().unwrap()).into(),
        "json" => SqlParam::json(&JsValue::from(value.clone())).unwrap(),
        "array" => SqlParam::array(list(value).iter().map(text)),
        other => panic!("unknown parameter kind {other}"),
    }
}

fn js_compat_number(text: &str) -> f64 {
    text.parse().unwrap()
}

pub struct FixedClock;

struct Ticks(Duration);

#[async_trait]
impl Interval for Ticks {
    async fn tick(&mut self) {
        tokio::time::sleep(self.0).await;
    }
}

#[async_trait]
impl Clock for FixedClock {
    fn now(&self) -> JsDate {
        JsDate(1_767_323_045_123)
    }

    async fn sleep(&self, _: Duration) {}

    fn interval(&self, period: Duration) -> Box<dyn Interval> {
        Box::new(Ticks(period))
    }

    fn timeout_signal(&self, _: Duration) -> AbortSignal {
        AbortSignal::new()
    }
}

pub struct FixedEnv(pub JsValue, pub JsValue);

impl EnvSource for FixedEnv {
    fn get(&self, name: &str) -> JsValue {
        match name {
            "LEGACY_SITE_CODE" => self.0.clone(),
            "LEGACY_STORAGE_CLUSTER_CODE" => self.1.clone(),
            other => panic!("unexpected environment variable {other}"),
        }
    }
}

pub fn placement() -> Arc<FixedEnv> {
    Arc::new(FixedEnv("fsn1".into(), "fsn1-ceph-1".into()))
}

pub fn assert_error(context: &str, expected: &Value, error: &Error) {
    assert_eq!(text(&expected["class"]), error.class(), "{context}");
    assert_eq!(text(&expected["text"]), error.to_string(), "{context}");
    assert_eq!(text(&expected["message"]), error.message(), "{context}");
    assert_eq!(expected["code"].as_str(), error.code(), "{context}");
}
