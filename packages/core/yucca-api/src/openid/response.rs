use component::{Error, HttpResponse, Result};
use js_compat::{JsObject, JsValue};

use super::challenges::parse_challenges;
use super::errors::{Code, challenge_error, processing, response_body_error, response_error};
use crate::utils::js::{Answer, header, response_json};

pub fn assert_string<'a>(value: Option<&'a JsValue>, name: &str) -> Result<&'a str> {
    let text = value.and_then(JsValue::as_str);
    let text = text.ok_or_else(|| processing(format!("{name} must be a string"), Code::InvalidResponse))?;
    if text.is_empty() {
        return Err(processing(format!("{name} must not be empty"), Code::InvalidResponse));
    }
    Ok(text)
}

pub fn number_complaint(value: Option<f64>, allows_zero: bool) -> Option<&'static str> {
    match value.filter(|value| value.is_finite()) {
        None => Some("must be a number"),
        Some(value) if value > 0.0 || (allows_zero && value == 0.0) => None,
        Some(_) if allows_zero => Some("must be a non-negative number"),
        Some(_) => Some("must be a positive number"),
    }
}

pub fn assert_number(value: Option<f64>, allows_zero: bool, name: &str) -> Result<()> {
    match number_complaint(value, allows_zero) {
        Some(complaint) => Err(processing(format!("{name} {complaint}"), Code::InvalidResponse)),
        None => Ok(()),
    }
}

pub fn property_name(property: &str) -> String {
    format!("\"response\" body \"{property}\" property")
}

pub fn content_type(response: &HttpResponse) -> Option<String> {
    let content_type = header(response, "content-type")?;
    content_type.split(';').next().map(str::to_owned)
}

fn assert_json(response: &HttpResponse) -> Result<()> {
    if content_type(response).as_deref() == Some("application/json") {
        return Ok(());
    }
    let message = "\"response\" content-type must be application/json";
    Err(response_error(message, Code::ResponseIsNotJson, response))
}

pub async fn json_body(answer: Answer) -> Result<JsObject> {
    let is_json = assert_json(&answer.head);
    let body = answer.read().await.and_then(|response| response_json(&response));
    let body = body.map_err(|error| is_json.err().unwrap_or_else(|| unreadable(error)))?;
    match body {
        JsValue::Object(body) => Ok(body),
        _ => Err(processing("\"response\" body must be a top level object", Code::InvalidResponse)),
    }
}

fn unreadable(error: Error) -> Error {
    processing("failed to parse \"response\" body as JSON", Code::ParseError).with_cause(error)
}

pub fn not_conform(label: &str, response: &HttpResponse) -> Error {
    let message = format!("\"response\" is not a conform {label} response (unexpected HTTP status code)");
    response_error(message, Code::ResponseIsNotConform, response)
}

pub fn check_challenges(response: &HttpResponse) -> Result<()> {
    match header(response, "www-authenticate").as_deref().and_then(parse_challenges) {
        Some(challenges) => Err(challenge_error(challenges, response.status)),
        None => Ok(()),
    }
}

pub async fn check_success(answer: Answer, label: &str) -> Result<Answer> {
    if answer.head.status == 200 {
        return Ok(answer);
    }
    check_challenges(&answer.head)?;
    let not_conform = not_conform(label, &answer.head);
    if !(400..500).contains(&answer.head.status) {
        return Err(not_conform);
    }
    assert_json(&answer.head)?;
    let response = answer.read().await.map_err(|_| not_conform.clone())?;
    match response_json(&response) {
        Ok(JsValue::Object(body)) if body.get("error").and_then(JsValue::as_str).is_some_and(|it| !it.is_empty()) => {
            Err(response_body_error(body, response.status))
        }
        _ => Err(not_conform),
    }
}
