use std::fs::{File, FileTimes};
use std::path::PathBuf;
use std::time::{Duration, UNIX_EPOCH};

use super::exchange::{Message, exchange, messages, serve};
use futures::stream::{self, StreamExt};
use js_compat::{JsValue, json_parse};

use super::app;
use super::fixture::{bytes, lines};

struct Case {
    name: String,
    is_worker: bool,
    quiet: Duration,
    request: Vec<u8>,
    response: Vec<u8>,
    is_closed: bool,
}

fn cases() -> Vec<Case> {
    let parse = |line: String| {
        let case = json_parse(&line).unwrap();
        let text = |key| case.get(key).and_then(JsValue::as_str).unwrap().to_owned();
        Case {
            name: text("name"),
            is_worker: text("app") == "worker",
            quiet: Duration::from_millis(case.get("quiet").and_then(JsValue::as_f64).unwrap() as u64),
            request: bytes(&text("request")),
            response: bytes(&text("response")),
            is_closed: case.get("closed") == Some(&JsValue::Bool(true)),
        }
    };
    lines("wire.jsonl.gz").map(parse).collect()
}

struct Directory(PathBuf);

impl Directory {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("wire-{}", std::process::id()));
        std::fs::create_dir_all(&path).unwrap();
        let log: String = (0..1000).map(|line| format!("{{\"line\":{line}}}\n")).collect();
        let files = [("log.jsonl", log, 1_700_000_000_123_600), ("empty.jsonl", String::new(), 1_700_000_001_000_000)];
        for (name, content, modified) in files {
            std::fs::write(path.join(name), content).unwrap();
            let times = FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_micros(modified));
            File::options().write(true).open(path.join(name)).unwrap().set_times(times).unwrap();
        }
        Self(path)
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        drop(std::fs::remove_dir_all(&self.0));
    }
}

/// `node:http` refuses a connection that carries on after `Connection: close`; hyper answers and closes.
const MORE_AFTER_CLOSE: &str = "connection close then more";

/// What hyper does not let a service decide: it answers HTTP/1.0 in kind, and gives refusals a length.
pub fn as_hyper_writes(mut messages: Vec<Message>, request: &[u8]) -> Vec<Message> {
    let is_old = request.windows(10).any(|window| window == b" HTTP/1.0\r");
    for message in &mut messages {
        if is_old {
            message.status = message.status.replace("HTTP/1.1", "HTTP/1.0");
        }
        if message.headers == [("connection".to_owned(), "close".to_owned())] {
            message.headers.push(("content-length".to_owned(), "0".to_owned()));
        }
    }
    messages
}

#[tokio::test(flavor = "multi_thread")]
async fn answers_like_nest() {
    let directory = Directory::new();
    let (_api, api_address) = serve(app::api(&directory.0)).await;
    let (_worker, worker_address) = serve(app::worker()).await;
    let mut cases = cases();
    cases.retain(|case| case.name != MORE_AFTER_CLOSE);
    let played = stream::iter(&cases).map(|case| async move {
        let address = if case.is_worker { worker_address } else { api_address };
        (case, exchange(address, &case.request, case.quiet).await)
    });
    let played: Vec<_> = played.buffer_unordered(24).collect().await;
    let mut mismatches = 0;
    for (case, actual) in played {
        let is_head = case.request.starts_with(b"HEAD");
        let expected = (as_hyper_writes(messages(&case.response, is_head), &case.request), case.is_closed);
        let actual = (messages(&actual.response, is_head), actual.is_closed);
        if expected != actual {
            mismatches += 1;
            println!("--- {}\nexpected {expected:?}\nactual   {actual:?}", case.name);
        }
    }
    assert!(cases.len() > 400);
    assert_eq!(mismatches, 0, "mismatches in {} exchanges", cases.len());
}
