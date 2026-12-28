pub mod capture;
pub mod context;
pub mod decode;
pub mod normalise;
pub mod wire;

use js_compat::{JsValue, json_parse};

pub fn fixture(name: &str) -> JsValue {
    let path = format!("{}/tests/fixtures/{name}.jsonl", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{path}: {error}"));
    json_parse(&text).unwrap_or_else(|error| panic!("{path}: {error:?}"))
}

pub fn array<'a>(value: &'a JsValue, key: &str) -> &'a [JsValue] {
    value.get(key).and_then(JsValue::as_array).unwrap_or_default()
}

pub fn text<'a>(value: &'a JsValue, key: &str) -> Option<&'a str> {
    value.get(key).and_then(JsValue::as_str)
}

pub fn number(value: &JsValue, key: &str) -> Option<f64> {
    value.get(key).and_then(JsValue::as_f64)
}

pub fn flag(value: &JsValue, key: &str) -> bool {
    value.get(key).and_then(JsValue::as_bool).unwrap_or(false)
}

pub fn strings(values: &[JsValue]) -> Vec<String> {
    values.iter().map(|value| value.as_str().unwrap_or_default().to_owned()).collect()
}

pub fn assert_lines(label: &str, actual: &[String], expected: &[String]) {
    for (index, (actual, expected)) in actual.iter().zip(expected).enumerate() {
        assert_eq!(actual, expected, "{label}: line {index}");
    }
    assert_eq!(actual.len(), expected.len(), "{label}: number of lines");
}
