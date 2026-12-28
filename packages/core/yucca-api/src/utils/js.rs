use component::{Error, Result};
use js_compat::{JsDate, JsError, JsValue, stringify_pretty, to_number as parse_number};

use http_server::schema::ZodError;

pub fn from_js_error(error: JsError) -> Error {
    Error::new(error.name, error.message)
}

pub fn from_zod_error(error: &ZodError) -> Error {
    let issues = JsValue::from(error.issues().to_vec());
    Error::new("ZodError", stringify_pretty(&issues).unwrap_or_default())
}

pub fn invalid_date() -> Error {
    Error::new("RangeError", "Invalid time value")
}

pub fn date(millis: f64) -> Result<JsDate> {
    JsDate::from_f64(millis).ok_or_else(invalid_date)
}

/// `Number(value)` for the values JSON and PostgreSQL produce.
pub fn to_number(value: &JsValue) -> f64 {
    match value {
        JsValue::Null => 0.0,
        JsValue::Bool(value) => f64::from(u8::from(*value)),
        JsValue::Number(value) => *value,
        JsValue::String(text) => parse_number(text),
        JsValue::Date(date) => date.millis() as f64,
        JsValue::Undefined | JsValue::Array(_) | JsValue::Object(_) => f64::NAN,
    }
}

pub fn is_truthy(value: Option<&JsValue>) -> bool {
    match value {
        None | Some(JsValue::Undefined | JsValue::Null) => false,
        Some(JsValue::Bool(value)) => *value,
        Some(JsValue::Number(value)) => *value != 0.0 && !value.is_nan(),
        Some(JsValue::String(text)) => !text.is_empty(),
        Some(JsValue::Date(_) | JsValue::Array(_) | JsValue::Object(_)) => true,
    }
}

/// `Math.max`, which `f64::max` differs from on NaN.
pub fn max(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() { f64::NAN } else { left.max(right) }
}

pub fn text_at<'a>(value: &'a JsValue, path: &[&str]) -> Option<&'a str> {
    at(value, path)?.as_str()
}

pub fn at<'a>(value: &'a JsValue, path: &[&str]) -> Option<&'a JsValue> {
    path.iter().try_fold(value, |value, key| value.get(key))
}
