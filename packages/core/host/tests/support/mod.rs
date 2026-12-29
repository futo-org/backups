//! Shared by tests that each use a part of it.
#![allow(dead_code)]

use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::time::Duration;

use component::{AbortSignal, Error, HttpClient, HttpRequest, HttpResponse};
use flate2::read::GzDecoder;
use host::NativeHttp;
use js_compat::{JsArray, JsObject, JsValue, json_parse, stringify};
use tokio::time::sleep;

pub fn cases(fixture: &str, override_variable: &str) -> Vec<JsValue> {
    let committed = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(fixture);
    let path = std::env::var_os(override_variable).map_or(committed, PathBuf::from);
    let lines = BufReader::new(GzDecoder::new(File::open(path).unwrap())).lines();
    lines.map(|line| json_parse(&line.unwrap()).unwrap()).collect()
}

pub fn text<'a>(value: &'a JsValue, name: &str) -> Option<&'a str> {
    value.get(name).and_then(JsValue::as_str)
}

pub fn list(value: Option<&JsValue>) -> Vec<JsValue> {
    value.and_then(JsValue::as_array).map(|items| items.to_vec()).unwrap_or_default()
}

pub fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| char::from(*byte)).collect()
}

pub fn bytes(latin1: &str) -> Vec<u8> {
    latin1.chars().map(|character| character as u8).collect()
}

fn array(items: impl IntoIterator<Item = JsValue>) -> JsValue {
    JsValue::Array(items.into_iter().collect::<JsArray>())
}

pub fn pair(name: &str, value: impl Into<JsValue>) -> JsValue {
    array([name.into(), value.into()])
}

/// The error as the oracle writes it down, where the class of a `DOMException` is its name.
pub fn describe(error: &Error) -> JsValue {
    let mut described = JsObject::new()
        .with("name", error.name())
        .with("message", error.message())
        .with("fields", array(error.fields().iter().map(|(name, value)| pair(name, value.clone()))));
    if !error.errors().is_empty() {
        described = described.with("errors", array(error.errors().iter().map(describe)));
    }
    if let Some(cause) = error.cause() {
        described = described.with("cause", describe(cause));
    }
    described.into()
}

fn outcome(result: Result<HttpResponse, Error>) -> JsValue {
    match result {
        Err(error) => JsObject::new().with("error", describe(&error)).into(),
        Ok(response) => JsObject::new()
            .with("status", response.status)
            .with("statusText", response.status_text)
            .with("url", response.url)
            .with("headers", array(response.headers.iter().map(|(name, value)| pair(name, value.as_str()))))
            .with("body", latin1(&response.body))
            .into(),
    }
}

pub fn millis(value: &JsValue, name: &str) -> Option<Duration> {
    value.get(name).and_then(JsValue::as_f64).map(|millis| Duration::from_millis(millis as u64))
}

fn signal(request: &JsValue) -> Option<AbortSignal> {
    let after = |delay: Duration, reason: Error| {
        let signal = AbortSignal::new();
        let aborted = signal.clone();
        tokio::spawn(async move {
            sleep(delay).await;
            aborted.abort(reason);
        });
        signal
    };
    if let Some(delay) = millis(request, "timeout") {
        return Some(after(delay, Error::timed_out()));
    }
    if text(request, "abort") == Some("before") {
        let signal = AbortSignal::new();
        signal.abort(Error::aborted());
        return Some(signal);
    }
    Some(after(millis(request, "abort")?, Error::aborted()))
}

pub async fn perform(client: &NativeHttp, request: JsValue) -> JsValue {
    sleep(millis(&request, "wait").unwrap_or_default()).await;
    let headers = list(request.get("headers")).into_iter().map(|header| {
        let [name, value] = &list(Some(&header))[..] else { panic!("not a pair") };
        (name.as_str().unwrap().to_owned(), value.as_str().unwrap().to_owned())
    });
    let binary = text(&request, "bytes").map(bytes);
    let body = binary.or_else(|| Some(text(&request, "body")?.as_bytes().to_vec()));
    let sent = client.send(HttpRequest {
        method: text(&request, "method").unwrap_or("GET").to_owned().leak(),
        url: text(&request, "url").unwrap().to_owned(),
        headers: headers.collect(),
        body: body.map(Into::into),
        signal: signal(&request),
        follow_redirects: request.get("manual").is_none(),
    });
    outcome(sent.await)
}

/// The class of a `DOMException` is not its name, which is what the errors of the core go by.
pub fn without_class(value: &JsValue) -> String {
    fn strip(value: &JsValue) -> JsValue {
        match value {
            JsValue::Object(object) => {
                let kept = object.iter().filter(|(name, _)| *name != "class");
                JsValue::Object(kept.map(|(name, value)| (name, strip(value))).collect())
            }
            JsValue::Array(items) => JsValue::Array(items.iter().map(strip).collect()),
            other => other.clone(),
        }
    }
    stringify(&strip(value)).unwrap()
}
