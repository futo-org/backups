use std::borrow::Cow;
use std::sync::Arc;

use bytes::Bytes;
use component::{Error, Result};
use futures::StreamExt;
use http::header::{
    ACCEPT, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED,
    LOCATION, PRAGMA, TRANSFER_ENCODING, VARY,
};
use http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, Empty, Full, StreamBody};
use hyper::body::Frame;
use js_compat::uri::encode_url;
use js_compat::{JsObject, JsValue, Zone, number_to_string, parse_date, stringify_within};
use sha1::{Digest, Sha1};
use tokio_util::sync::CancellationToken;

use super::accept::preferred;
use super::content_type::{self, ContentType};
use super::events::{self, EventStream};
use super::file::{self, FileDownload};
use super::head::{Head, HeaderList, is_json};
use super::text::{escape_html, header_value, joined};

/// As deep as Node writes JSON recursively in a Nest handler before its stack overflows.
const RECURSIVE_JSON_LEVELS: usize = 4932;

pub(super) type Body = UnsyncBoxBody<Bytes, std::io::Error>;

pub enum Reply {
    /// The return value of the handler: objects become JSON, other values text, and nothing an empty body.
    Value(JsValue),
    Bytes(Bytes),
    Redirect {
        status: u16,
        url: String,
    },
    Events(EventStream),
    File(FileDownload),
}

impl Reply {
    pub const EMPTY: Self = Self::Value(JsValue::Undefined);

    pub fn redirect(url: impl Into<String>) -> Self {
        Self::Redirect { status: 302, url: url.into() }
    }
}

impl<V: Into<JsValue>> From<V> for Reply {
    fn from(value: V) -> Self {
        Self::Value(value.into())
    }
}

#[derive(Clone)]
pub(super) struct Conditions {
    pub method: Method,
    pub target: String,
    pub headers: Arc<HeaderMap>,
    pub closed: CancellationToken,
}

impl Conditions {
    pub fn header(&self, name: &HeaderName) -> Option<Cow<'_, str>> {
        joined(&self.headers, name).filter(|value| !value.is_empty())
    }

    fn is_fresh(&self, head: &Head) -> bool {
        matches!(self.method, Method::GET | Method::HEAD)
            && (head.status.is_success() || head.status == StatusCode::NOT_MODIFIED)
            && self.matches_cached(&head.headers)
    }

    /// The `fresh` package.
    pub fn matches_cached(&self, headers: &HeaderList) -> bool {
        let is_reload = |header: Cow<'_, str>| header.split(',').any(|token| js_compat::trim(token) == "no-cache");
        if self.header(&CACHE_CONTROL).is_some_and(is_reload) {
            return false;
        }
        let known = |name| headers.get(name).and_then(|value| value.to_str().ok());
        if let Some(wanted) = self.header(&IF_NONE_MATCH) {
            return wanted == "*" || known(&ETAG).is_some_and(|etag| lists_tag(&wanted, etag));
        }
        let Some(since) = self.header(&IF_MODIFIED_SINCE) else { return false };
        let time = |text: &str| parse_date(text, &Zone::utc());
        matches!((known(&LAST_MODIFIED).and_then(time), time(&since)), (Some(modified), Some(since)) if modified <= since)
    }
}

pub(super) fn lists_tag(list: &str, etag: &str) -> bool {
    let opaque = |tag: &str| tag.strip_prefix("W/").map(str::to_owned);
    list.split(',')
        .map(|tag| tag.trim_matches(' '))
        .any(|tag| tag == etag || opaque(tag).as_deref() == Some(etag) || opaque(etag).as_deref() == Some(tag))
}

fn entity_tag(body: &[u8]) -> HeaderValue {
    let digest = js_compat::base64::encode(Sha1::digest(body));
    HeaderValue::from_str(&format!("W/\"{:x}-{}\"", body.len(), &digest[..27])).expect("an entity tag is ASCII")
}

pub(super) fn empty() -> Body {
    Empty::new().map_err(|never| match never {}).boxed_unsync()
}

/// An empty body of unknown length, which `node:http` sends chunked.
pub(super) fn chunked_empty() -> Body {
    StreamBody::new(futures::stream::empty()).boxed_unsync()
}

pub(super) fn full(bytes: Bytes) -> Body {
    Full::new(bytes).map_err(|never| match never {}).boxed_unsync()
}

pub(super) fn send(conditions: &Conditions, head: &mut Head, body: Option<Bytes>) -> Body {
    if let Some(body) = &body {
        head.headers.set(CONTENT_LENGTH, HeaderValue::from(body.len()));
        if !head.headers.contains(&ETAG) {
            head.headers.set(ETAG, entity_tag(body));
        }
    }
    if conditions.is_fresh(head) {
        head.status = StatusCode::NOT_MODIFIED;
    }
    if matches!(head.status, StatusCode::NO_CONTENT | StatusCode::NOT_MODIFIED) {
        head.headers.remove(&[CONTENT_TYPE, CONTENT_LENGTH, TRANSFER_ENCODING]);
        return empty();
    }
    body.filter(|body| conditions.method != Method::HEAD && !body.is_empty()).map_or_else(empty, full)
}

fn send_text(conditions: &Conditions, head: &mut Head, text: String, default_type: &'static str) -> Body {
    let given = head.headers.get(&CONTENT_TYPE).and_then(|value| content_type::parse(value.to_str().ok()?));
    let content_type = given.unwrap_or_else(|| ContentType::new(default_type)).with_charset("utf-8").to_string();
    let content_type = HeaderValue::try_from(content_type).expect("a media type is ASCII");
    head.headers.set(CONTENT_TYPE, content_type);
    send(conditions, head, Some(text.into()))
}

fn send_value(conditions: &Conditions, head: &mut Head, value: &JsValue) -> Result<Body> {
    let text = match value {
        JsValue::Undefined | JsValue::Null => return Ok(send(conditions, head, None)),
        JsValue::String(text) => text.clone(),
        JsValue::Bool(value) => value.to_string(),
        JsValue::Number(value) => number_to_string(*value),
        JsValue::Date(_) | JsValue::Array(_) | JsValue::Object(_) => {
            let json = stringify_within(value, RECURSIVE_JSON_LEVELS)
                .map_err(|error| Error::new(error.name, error.message))?
                .unwrap_or_default();
            return Ok(send_text(conditions, head, json, "application/json"));
        }
    };
    Ok(send_text(conditions, head, text, "text/html"))
}

fn redirect(conditions: &Conditions, head: &mut Head, status: u16, url: &str) -> Body {
    let address = encode_url(url);
    head.status = StatusCode::from_u16(status).expect("a valid status code");
    let reason = head.status.canonical_reason().unwrap_or_default();
    let accept = joined(&conditions.headers, &ACCEPT);
    let (content_type, body) = match preferred(accept.as_deref(), &[("text", "plain"), ("text", "html")]) {
        Some(0) => (Some("text/plain; charset=utf-8"), format!("{reason}. Redirecting to {address}")),
        Some(_) => {
            let body = format!("<p>{reason}. Redirecting to {}</p>", escape_html(&address));
            (Some("text/html; charset=utf-8"), body)
        }
        None => (None, String::new()),
    };
    head.headers.set(LOCATION, header_value(&address).expect("encode_url leaves ASCII"));
    head.headers.set_static(VARY, "Accept");
    if let Some(content_type) = content_type {
        head.headers.set_static(CONTENT_TYPE, content_type);
    }
    head.headers.set(CONTENT_LENGTH, HeaderValue::from(body.len()));
    if conditions.method == Method::HEAD || body.is_empty() { empty() } else { full(body.into()) }
}

async fn stream_events(conditions: &Conditions, head: &mut Head, events: EventStream) -> Result<Body> {
    let Some(chunks) = events::start(events).await? else { return Ok(empty()) };
    let headers = [
        (CONTENT_TYPE, "text/event-stream"),
        (http::header::CONNECTION, "keep-alive"),
        (CACHE_CONTROL, "private, no-cache, no-store, must-revalidate, max-age=0, no-transform"),
        (PRAGMA, "no-cache"),
        (HeaderName::from_static("expire"), "0"),
        (HeaderName::from_static("x-accel-buffering"), "no"),
    ];
    for (name, value) in headers {
        head.headers.set_static(name, value);
    }
    if conditions.method == Method::HEAD {
        let events = chunks.for_each(|_| std::future::ready(()));
        tokio::spawn(conditions.closed.clone().run_until_cancelled_owned(events));
        return Ok(chunked_empty());
    }
    Ok(StreamBody::new(chunks.map(|chunk| Ok(Frame::data(chunk)))).boxed_unsync())
}

pub(super) async fn send_reply(conditions: &Conditions, head: &mut Head, reply: Reply) -> Result<Body> {
    match reply {
        Reply::Value(value) => send_value(conditions, head, &value),
        Reply::Bytes(bytes) => {
            if !head.headers.contains(&CONTENT_TYPE) {
                head.headers.set_static(CONTENT_TYPE, "application/octet-stream");
            }
            Ok(send(conditions, head, Some(bytes)))
        }
        Reply::Redirect { status, url } => Ok(redirect(conditions, head, status, &url)),
        Reply::Events(events) => stream_events(conditions, head, events).await,
        Reply::File(download) => file::send(conditions, head, download).await,
    }
}

/// The status and body `BaseExceptionFilter` answers with.
pub fn error_response(error: &Error) -> (u16, JsValue) {
    match error.http_body() {
        Some(http) => {
            let body = match &http.body {
                body @ (JsValue::Object(_) | JsValue::Array(_)) => body.clone(),
                message => JsObject::new().with("statusCode", http.status).with("message", message.clone()).into(),
            };
            (http.status, body)
        }
        None => (500, JsObject::new().with("statusCode", 500_u16).with("message", "Internal server error").into()),
    }
}

/// Whether an error is sent as JSON although the handler has announced another type.
pub(super) fn is_mislabelled(headers: &HeaderList, error: &Error) -> bool {
    let (_, body) = error_response(error);
    let is_marked = body.get("statusCode").and_then(JsValue::as_f64).is_some_and(|status| status >= 400.0);
    is_marked && !is_json(headers)
}

pub(super) fn send_error(conditions: &Conditions, head: &mut Head, error: &Error) -> Body {
    if is_mislabelled(&head.headers, error) {
        head.headers.set_static(CONTENT_TYPE, "application/json");
    }
    let (status, body) = error_response(error);
    head.status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    send_value(conditions, head, &body).unwrap_or_else(|_| empty())
}
