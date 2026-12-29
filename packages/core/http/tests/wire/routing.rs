use std::time::Duration;

use futures::stream::{self, StreamExt};
use http::{HeaderName, HeaderValue, Method};
use http_server::server::{App, Reply, Request, Route, Unguarded};
use js_compat::{JsObject, JsValue, json_parse};

use super::exchange::{Message, exchange, messages, serve};
use super::fixture::{bytes, lines};

const PATIENCE: Duration = Duration::from_secs(20);

pub fn text<'a>(value: &'a JsValue, key: &str) -> &'a str {
    value.get(key).and_then(JsValue::as_str).unwrap()
}

pub fn list<'a>(value: &'a JsValue, key: &str) -> &'a [JsValue] {
    value.get(key).and_then(JsValue::as_array).unwrap()
}

pub fn route(route: &JsValue) -> Route<()> {
    let label = text(route, "label").to_owned();
    let handler = move |request: Request| {
        let reply = JsObject::new().with("label", label.as_str()).with("params", request.params);
        std::future::ready(Ok(Reply::from(reply)))
    };
    let method = Method::from_bytes(text(route, "method").as_bytes()).unwrap();
    let mut built = Route::new(method, text(route, "pattern"), "Controller.method", (), handler);
    if let Some(status) = route.get("status").and_then(JsValue::as_f64) {
        built.status = status as u16;
    }
    for header in list(route, "headers") {
        let [JsValue::String(name), JsValue::String(value)] = header.as_array().unwrap() else { panic!("a pair") };
        built.headers.push((name.parse::<HeaderName>().unwrap(), HeaderValue::from_str(value).unwrap()));
    }
    built
}

pub fn without_tag(mut messages: Vec<Message>) -> Vec<Message> {
    for (name, value) in messages.iter_mut().flat_map(|message| &mut message.headers) {
        if name == "etag" {
            "any".clone_into(value);
        }
    }
    messages
}

#[tokio::test(flavor = "multi_thread")]
async fn routes_like_nest() {
    for line in lines("routing.jsonl.gz") {
        let table = json_parse(&line).unwrap();
        let routes = list(&table, "routes").iter().map(route).collect();
        let (server, address) = serve(App::new(routes, Unguarded).prefix("/api")).await;
        let exchanges = list(&table, "exchanges").iter().map(|exchange| {
            let [JsValue::String(line), JsValue::String(response)] = exchange.as_array().unwrap() else {
                panic!("a pair")
            };
            (line, response)
        });
        let count = exchanges.len();
        assert!(count > 2000);
        let played = stream::iter(exchanges).map(|(line, expected)| async move {
            let request = format!("{line} HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n");
            let actual = exchange(address, request.as_bytes(), PATIENCE).await;
            let is_head = line.starts_with("HEAD ");
            let expected = messages(&bytes(expected), is_head);
            (line, expected, without_tag(messages(&actual.response, is_head)))
        });
        let mismatches = played.buffer_unordered(32).filter(|(line, expected, actual)| {
            let is_different = expected != actual;
            if is_different {
                println!("--- {line}\nexpected {expected:?}\nactual   {actual:?}");
            }
            std::future::ready(is_different)
        });
        assert_eq!(mismatches.count().await, 0, "mismatches in {count} exchanges of {}", text(&table, "role"));
        server.stop().await;
    }
}
