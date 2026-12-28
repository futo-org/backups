use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use component::{Error, Result};
use futures::stream::{self, StreamExt};
use http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, SET_COOKIE};
use http_server::server::{App, Next, Pipeline, Reply, Request, Route, ServerEvent};
use js_compat::{JsValue, json_parse};

use super::exchange::{Message, exchange, messages, serve};
use super::fixture::{bytes, lines};
use super::nest::as_hyper_writes;
use super::routing::{list, route, text, without_tag};

struct Recorded {
    app: String,
    quiet: Duration,
    request: String,
    messages: Vec<Message>,
    is_closed: bool,
}

/// Answers a routed request with what the real application said. Only what the server must work out by itself is
/// left to it, and it must not route a request that Nest rejected before the guards.
struct Canned(Arc<Message>);

fn header<'a>(message: &'a Message, name: &str) -> Option<&'a str> {
    message.headers.iter().find(|(known, _)| known == name).map(|(_, value)| value.as_str())
}

fn status(message: &Message) -> u16 {
    message.status.split(' ').nth(1).and_then(|status| status.parse().ok()).unwrap()
}

fn is_decided_before_guards(message: &Message) -> bool {
    let markers = ["Cannot ", "Failed to decode", "is not valid JSON", "in JSON at", "JSON input", "unsupported "];
    let others = ["request entity too large", "incorrect header check"];
    status(message) >= 400 && markers.iter().chain(&others).any(|marker| message.body.contains(marker))
}

fn events(body: &str) -> Reply {
    let event = |text: &str| {
        let data = text.lines().find_map(|line| line.strip_prefix("data: ")).unwrap();
        Ok(ServerEvent::new(data))
    };
    let (body, is_open) = body.strip_suffix("(open)").map_or((body, false), |body| (body, true));
    let events: Vec<_> = body.trim_start().split("\n\n").filter(|event| !event.is_empty()).map(event).collect();
    let rest = if is_open { stream::pending().boxed() } else { stream::empty().boxed() };
    Reply::Events(stream::iter(events).chain(rest).boxed())
}

fn json(message: &Message, is_head: bool) -> JsValue {
    if is_head || message.body.is_empty() { JsValue::from("") } else { json_parse(&message.body).unwrap() }
}

impl Canned {
    fn reply(&self, request: &Request) -> Result<Reply> {
        let (message, response) = (&*self.0, &request.response);
        assert!(!is_decided_before_guards(message), "routed {} {}", request.method, request.target);
        for (_, value) in message.headers.iter().filter(|(name, _)| name == "set-cookie") {
            response.append_header(SET_COOKIE, value)?;
        }
        let status = status(message);
        if let Some(url) = header(message, "location") {
            return Ok(Reply::Redirect { status, url: url.to_owned() });
        }
        let is_head = request.method == http::Method::HEAD;
        if status == 304
            && let Some(tag) = header(message, "etag")
        {
            response.set_header(ETAG, tag)?;
        }
        if status >= 400 && !is_head {
            return Err(Error::http_with_body("Canned", status, "", json(message, false)));
        }
        response.set_status(if status == 304 { 200 } else { status });
        let content_type = header(message, "content-type");
        if content_type == Some("text/event-stream") {
            return Ok(if is_head { events("(open)") } else { events(&message.body) });
        }
        if let Some(caching) = header(message, "cache-control") {
            response.set_header(CACHE_CONTROL, caching)?;
        }
        if is_head && let Some(content_type) = content_type {
            response.set_header(CONTENT_TYPE, content_type)?;
            return Ok("x".repeat(header(message, "content-length").unwrap().parse().unwrap()).into());
        }
        Ok(if content_type.is_none() { Reply::EMPTY } else { json(message, false).into() })
    }
}

#[async_trait]
impl Pipeline<()> for Canned {
    async fn intercept(&self, _: &Route<()>, request: Request, _: Next<'_, ()>) -> Result<Reply> {
        self.reply(&request)
    }
}

/// The entity tag of an unknown body cannot be reproduced.
fn comparable(response: &[u8], request: &str) -> Vec<Message> {
    if request.starts_with("HEAD ") { without_tag(messages(response, true)) } else { messages(response, false) }
}

fn recorded(line: &str) -> Recorded {
    let recorded = json_parse(line).unwrap();
    let request = text(&recorded, "request");
    let messages = comparable(&bytes(text(&recorded, "response")), request);
    Recorded {
        app: text(&recorded, "app").to_owned(),
        quiet: Duration::from_millis(recorded.get("quiet").and_then(JsValue::as_f64).unwrap() as u64),
        messages: as_hyper_writes(messages, request.as_bytes()),
        request: request.to_owned(),
        is_closed: recorded.get("closed") == Some(&JsValue::Bool(true)),
    }
}

/// The parser of hyper refuses these characters in a target, which `node:http` lets through.
fn is_refused_by_hyper(request: &str) -> bool {
    request.lines().next().unwrap_or_default().contains(['<', '"', '#'])
}

/// The Swagger UI is not part of the port, but the document it shows is.
fn is_swagger_ui(request: &str) -> bool {
    request.starts_with("GET /doc") || request.starts_with("GET /api/spec.yaml")
}

fn app(recorded: &Recorded, table: &[JsValue]) -> App<()> {
    let canned = Canned(Arc::new(recorded.messages.last().cloned().unwrap_or_else(|| panic!("an answer"))));
    let Some(table) = table.iter().find(|table| text(table, "role") == recorded.app) else {
        return App::new(Vec::new(), canned);
    };
    let app = App::new(list(table, "routes").iter().map(route).collect(), canned).prefix("/api");
    if recorded.app == "api" { app.keep_raw_body() } else { app }
}

/// The raw batteries once sent to the real applications, replayed on their route tables.
#[tokio::test(flavor = "multi_thread")]
async fn answers_like_the_real_applications() {
    let table: Vec<_> = lines("routing.jsonl.gz").map(|line| json_parse(&line).unwrap()).collect();
    let recorded: Vec<_> = lines("real-app.jsonl.gz").map(|line| recorded(&line)).collect();
    let recorded = recorded.iter().filter(|case| !is_refused_by_hyper(&case.request) && !is_swagger_ui(&case.request));
    let played = stream::iter(recorded).map(|case| {
        let app = app(case, &table);
        async move {
            let (_server, address) = serve(app).await;
            let actual = exchange(address, &bytes(&case.request), case.quiet).await;
            let actual = (comparable(&actual.response, &case.request), actual.is_closed);
            let is_same = (&case.messages, case.is_closed) == (&actual.0, actual.1);
            if !is_same {
                println!(
                    "--- {}\nexpected {:?}\nactual   {actual:?}",
                    case.request.lines().next().unwrap(),
                    case.messages
                );
            }
            is_same
        }
    });
    let outcomes: Vec<_> = played.buffer_unordered(24).collect().await;
    assert!(outcomes.len() > 160);
    let mismatches = outcomes.iter().filter(|is_same| !**is_same).count();
    assert_eq!(mismatches, 0, "mismatches in {} exchanges", outcomes.len());
}
