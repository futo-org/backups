#![allow(dead_code)]

#[cfg(feature = "server")]
pub mod world;

use component::Error;
use js_compat::{JsObject, JsValue, json_parse, stringify};
use sha2::{Digest, Sha256};

pub fn fixture(name: &str) -> JsValue {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    json_parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

pub fn array(value: &JsValue) -> &[JsValue] {
    value.as_array().unwrap()
}

pub fn rows<const N: usize>(value: &JsValue) -> impl Iterator<Item = [&JsValue; N]> {
    array(value).iter().map(|row| array(row).iter().collect::<Vec<_>>().try_into().unwrap())
}

pub fn text(value: &JsValue) -> &str {
    value.as_str().unwrap()
}

pub fn flag(value: &JsValue) -> bool {
    value.as_bool().unwrap()
}

pub fn number(value: &JsValue) -> f64 {
    value.as_f64().unwrap()
}

pub fn optional_number(value: &JsValue) -> Option<f64> {
    if value.is_nullish() { None } else { Some(number(value)) }
}

pub fn json(value: &JsValue) -> String {
    stringify(value).unwrap()
}

pub fn assert_json(actual: &JsValue, expected: &JsValue, context: &str) {
    assert_eq!(json(actual), json(expected), "{context}");
}

pub fn digest(text: &str) -> String {
    hex::encode(&Sha256::digest(text)[..8])
}

pub fn describe_error(error: &Error) -> JsObject {
    let described = JsObject::new().with("type", error.class()).with("text", error.to_string());
    error.code().into_iter().fold(described, |described, code| described.with("code", code))
}

pub fn outcome<T: Into<JsValue>>(result: Result<T, Error>) -> JsValue {
    match result {
        Ok(value) => JsObject::new().with("ok", value),
        Err(error) => JsObject::new().with("error", describe_error(&error)),
    }
    .into()
}
