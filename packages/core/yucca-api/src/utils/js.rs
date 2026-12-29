use std::borrow::Cow;

use bytes::Bytes;
use component::{BoxFuture, Ctx, Error, FromJs, HttpRequest, HttpResponse, OpenResponse, Result};
use indexmap::IndexSet;
use js_compat::urls::JsUrl;
use js_compat::{
    JsDate, JsError, JsObject, JsValue, json_parse, numbers, stringify_pretty, to_number as parse_number, utf16,
};

use http_server::schema::{Schema, ZodError};

pub fn from_js_error(error: JsError) -> Error {
    Error::new(error.name, error.message)
}

pub fn from_zod_error(error: &ZodError) -> Error {
    let issues = JsValue::from(error.issues().to_vec());
    Error::new("ZodError", stringify_pretty(&issues).unwrap_or_default())
}

pub fn parse_with<T: FromJs>(schema: &Schema, value: JsValue) -> Result<T> {
    T::from_js(schema.parse(value).map_err(|error| from_zod_error(&error))?)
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

/// `Number(value ?? 0)`
pub fn number_or_zero(value: &JsValue) -> f64 {
    if value.is_nullish() { 0.0 } else { to_number(value) }
}

/// `value || undefined`
pub fn non_empty<T: AsRef<str>>(text: Option<T>) -> Option<T> {
    text.filter(|text| !text.as_ref().is_empty())
}

/// `[...new Set(values)]`
pub fn unique(values: impl IntoIterator<Item = String>) -> Vec<String> {
    values.into_iter().collect::<IndexSet<_>>().into_iter().collect()
}

/// `typeof value === 'number' ? value : parseFloat(value)`
pub fn parse_float(value: Option<&JsValue>) -> f64 {
    match value {
        Some(JsValue::Number(value)) => *value,
        Some(JsValue::String(text)) => numbers::parse_float(text),
        Some(JsValue::Array(values)) => parse_float(values.first()),
        _ => f64::NAN,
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

/// `left <= right`, which compares two texts by their code units and all other values as numbers.
pub fn is_at_most(left: &JsValue, right: &JsValue) -> bool {
    match (left, right) {
        (JsValue::String(left), JsValue::String(right)) => utf16::compare(left, right).is_le(),
        _ => to_number(left) <= to_number(right),
    }
}

/// `Math.max`, which `f64::max` differs from on NaN.
pub fn max(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() { f64::NAN } else { left.max(right) }
}

/// `Math.min`, which `f64::min` differs from on NaN.
pub fn min(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() { f64::NAN } else { left.min(right) }
}

pub fn text_at<'a>(value: &'a JsValue, path: &[&str]) -> Option<&'a str> {
    at(value, path)?.as_str()
}

pub fn at<'a>(value: &'a JsValue, path: &[&str]) -> Option<&'a JsValue> {
    path.iter().try_fold(value, |value, key| value.get(key))
}

pub fn join_url(base: &str, input: &str) -> Result<JsUrl> {
    JsUrl::join(base, input).map_err(|error| invalid_url(error, input).with_field("base", base))
}

/// `new URL(path, base).href`
pub fn link_to(base: &str, path: &str) -> Result<String> {
    join_url(base, path).map(|url| url.href().to_owned())
}

pub fn parse_url(input: &str) -> Result<JsUrl> {
    JsUrl::parse(input).map_err(|error| invalid_url(error, input))
}

fn invalid_url(error: JsError, input: &str) -> Error {
    const CODE: &str = "ERR_INVALID_URL";
    from_js_error(error).with_code(CODE).with_field("code", CODE).with_field("input", input)
}

/// `new TextDecoder().decode(bytes)`, which drops a byte order mark.
pub fn decode_text(bytes: &[u8]) -> Cow<'_, str> {
    const BYTE_ORDER_MARK: &[u8] = b"\xef\xbb\xbf";
    String::from_utf8_lossy(bytes.strip_prefix(BYTE_ORDER_MARK).unwrap_or(bytes))
}

pub fn response_text(response: &HttpResponse) -> String {
    decode_text(&response.body).into_owned()
}

pub fn header(response: &HttpResponse, name: &str) -> Option<String> {
    let mut values =
        response.headers.iter().filter(|(known, _)| known.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str());
    let first = values.next()?.to_owned();
    Some(values.fold(first, |joined, value| joined + ", " + value))
}

/// What `fetch` resolves with: `head` has no body yet.
pub struct Answer {
    pub head: HttpResponse,
    body: BoxFuture<'static, Result<Bytes>>,
}

impl Answer {
    pub async fn read(self) -> Result<HttpResponse> {
        Ok(HttpResponse { body: self.body.await?, ..self.head })
    }
}

pub async fn fetch(ctx: &Ctx, request: HttpRequest) -> Result<Answer> {
    let OpenResponse { status, status_text, url, headers, body } = ctx.http.open(request).await?;
    Ok(Answer { head: HttpResponse { status, status_text, url, headers, body: Bytes::new() }, body })
}

pub fn response_json(response: &HttpResponse) -> Result<JsValue> {
    json_parse(&decode_text(&response.body)).map_err(from_js_error)
}

pub fn is_success(response: &HttpResponse) -> bool {
    (200..300).contains(&response.status)
}

pub fn property<'a>(value: &'a JsValue, key: &str) -> Result<&'a JsValue> {
    static UNDEFINED: JsValue = JsValue::Undefined;
    match value {
        JsValue::Undefined | JsValue::Null => {
            let kind = if value.is_undefined() { "undefined" } else { "null" };
            Err(Error::type_error(format!("Cannot read properties of {kind} (reading '{key}')")))
        }
        value => Ok(value.get(key).unwrap_or(&UNDEFINED)),
    }
}

pub fn error_like(error: &Error) -> JsObject {
    let mut like = error.fields().clone().with("message", error.message());
    if let Some(code) = error.code() {
        like.insert("code", code);
    }
    if let Some(cause) = error.cause() {
        like.insert("cause", error_like(cause));
    }
    like
}
