use bytes::Bytes;
use component::{Error, Result};
use futures::stream::{BoxStream, StreamExt};
use js_compat::{JsValue, number_to_string, stringify};

/// A `MessageEvent` of an `@Sse()` handler. `id` counts up from one unless it is given.
#[derive(Clone, Debug, Default)]
pub struct ServerEvent {
    pub data: JsValue,
    pub kind: Option<String>,
    pub id: Option<String>,
    pub retry: Option<f64>,
}

impl ServerEvent {
    pub fn new(data: impl Into<JsValue>) -> Self {
        Self { data: data.into(), ..Self::default() }
    }
}

pub type EventStream = BoxStream<'static, Result<ServerEvent>>;

fn push_field(text: &mut String, name: &str, value: &str) {
    let value: String = value.chars().filter(|character| !matches!(character, '\r' | '\n')).collect();
    text.extend([name, ": ", &value, "\n"]);
}

fn push_data(text: &mut String, data: &JsValue) {
    let data = match data {
        JsValue::Undefined | JsValue::Null => return,
        JsValue::String(data) => data.clone(),
        data => stringify(data).unwrap_or_default(),
    };
    for line in data.replace("\r\n", "\n").split(['\r', '\n']) {
        text.extend(["data: ", line, "\n"]);
    }
}

fn serialize(event: &ServerEvent, last_id: &mut u64) -> Bytes {
    let mut text = String::new();
    if let Some(kind) = event.kind.as_deref().filter(|kind| !kind.is_empty()) {
        push_field(&mut text, "event", kind);
    }
    match &event.id {
        Some(id) => push_field(&mut text, "id", id),
        None => {
            *last_id += 1;
            push_field(&mut text, "id", &last_id.to_string());
        }
    }
    if let Some(retry) = event.retry {
        push_field(&mut text, "retry", &number_to_string(retry));
    }
    push_data(&mut text, &event.data);
    text.push('\n');
    text.into()
}

fn failure(error: &Error) -> ServerEvent {
    ServerEvent { kind: Some("error".to_owned()), ..ServerEvent::new(error.message()) }
}

/// The chunks of the response, or the error that prevented the first event, or nothing if the stream ended right away.
/// Like Nest, the headers go out once a stream has not failed right away, without waiting for an event.
pub(super) async fn start(mut events: EventStream) -> Result<Option<BoxStream<'static, Bytes>>> {
    let mut first = None;
    for _ in 0..2 {
        if let std::task::Poll::Ready(event) = futures::poll!(events.next()) {
            first = Some(event);
            break;
        }
        tokio::task::yield_now().await;
    }
    let events = match first {
        Some(Some(Err(error))) => return Err(error),
        Some(Some(Ok(event))) => futures::stream::once(async { Ok(event) }).chain(events).boxed(),
        Some(None) => return Ok(None),
        None => events,
    };
    let mut last_id = 0;
    let chunks = events.scan(false, move |has_failed, event| {
        let chunk = (!*has_failed).then(|| {
            *has_failed = event.is_err();
            serialize(&event.unwrap_or_else(|error| failure(&error)), &mut last_id)
        });
        std::future::ready(chunk)
    });
    Ok(Some(futures::stream::once(async { Bytes::from_static(b"\n") }).chain(chunks).boxed()))
}
