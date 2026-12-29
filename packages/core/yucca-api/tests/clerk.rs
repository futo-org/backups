//! Replays what the TypeScript repository sent to a scripted server, with the HTTP client of production.
//! `node packages/core/yucca-api/tests/generators/clerk.mjs` writes the fixture.
#![allow(clippy::disallowed_methods, reason = "the server is not part of the core")]

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use async_trait::async_trait;
use component::{AbortSignal, Clock, Ctx, Fields, FromJs, Interval, Level, LogSink, MetricKind, Metrics, Result, ToJs};
use js_compat::{JsArray, JsDate, JsObject, JsValue, json_parse, stringify};
use yucca_api::repositories::clerk::ClerkRepository;

#[derive(Default)]
struct RecordingClock(Mutex<Vec<f64>>);

#[async_trait]
impl Clock for RecordingClock {
    fn now(&self) -> JsDate {
        JsDate(0)
    }

    async fn sleep(&self, duration: Duration) {
        let millis = duration.as_millis();
        let timer = if (1..=i32::MAX as u128).contains(&millis) { millis } else { 1 };
        self.0.lock().unwrap().push(timer as f64);
    }

    fn interval(&self, _: Duration) -> Box<dyn Interval> {
        unreachable!()
    }

    fn timeout_signal(&self, _: Duration) -> AbortSignal {
        unreachable!()
    }
}

struct Silent;

impl LogSink for Silent {
    fn log(&self, _: Level, _: Option<&str>, _: &str, _: Fields) {}
}

impl Metrics for Silent {
    fn record(&self, _: MetricKind, _: &str, _: Option<&str>, _: f64, _: Fields) {}
}

fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| char::from(*byte)).collect()
}

fn read_request(stream: &mut TcpStream) -> Option<String> {
    let mut received = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(count) => received.extend_from_slice(&chunk[..count]),
        }
        let text = latin1(&received);
        let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
        let declared = head.lines().find_map(|line| line.strip_prefix("content-length: "));
        if body.chars().count() >= declared.map_or(0, |length| length.parse().unwrap()) {
            return Some(text);
        }
    }
}

struct Answer {
    bytes: Vec<u8>,
    is_cut: bool,
}

impl Answer {
    fn of(recorded: &JsValue) -> Self {
        let (text, ending) = match recorded {
            JsValue::Array(parts) => (&parts[0], parts[1].as_str()),
            text => (text, None),
        };
        Self { bytes: text.as_str().unwrap().chars().map(|byte| byte as u8).collect(), is_cut: ending == Some("cut") }
    }
}

fn serve(answers: Vec<Answer>, requests: Arc<Mutex<Vec<String>>>) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let answers = Arc::new(Mutex::new(answers.into_iter()));
    thread::spawn(move || {
        for stream in listener.incoming() {
            let (mut stream, answers, requests) = (stream.unwrap(), answers.clone(), requests.clone());
            thread::spawn(move || {
                while let Some(request) = read_request(&mut stream) {
                    requests.lock().unwrap().push(request.replace(&format!("127.0.0.1:{port}"), "HOST"));
                    let answer = answers.lock().unwrap().next().unwrap();
                    stream.write_all(&answer.bytes).unwrap();
                    if answer.is_cut {
                        return;
                    }
                }
            });
        }
    });
    port
}

fn parameter<T: FromJs>(parameters: &[JsValue], index: usize) -> T {
    T::from_js(parameters[index].clone()).unwrap()
}

async fn call(repository: &ClerkRepository, method: &str, parameters: &[JsValue]) -> Result<JsValue> {
    match method {
        "listUsers" => repository.list_users().await.map(|users| users.to_js()),
        "createUser" => repository.create_user(parameter(parameters, 0)).await.map(|user| user.to_js()),
        "updatePassword" => {
            let clerk_id: String = parameter(parameters, 0);
            repository.update_password(&clerk_id, parameter(parameters, 1)).await.map(|()| JsValue::Null)
        }
        "deleteUser" => repository.delete_user(&parameter::<String>(parameters, 0)).await.map(|()| JsValue::Null),
        method => panic!("no call of {method}"),
    }
}

fn list<T: Into<JsValue>>(items: impl IntoIterator<Item = T>) -> JsValue {
    JsValue::Array(items.into_iter().map(Into::into).collect::<JsArray>())
}

fn items<'a>(scenario: &'a JsValue, name: &str) -> &'a [JsValue] {
    scenario.get(name).unwrap().as_array().unwrap()
}

#[tokio::test]
async fn sends_the_requests_of_the_original() {
    let recorded = json_parse(include_str!("fixtures/clerk.json")).unwrap();
    for scenario in recorded.as_array().unwrap() {
        let clock = Arc::new(RecordingClock::default());
        let ctx = Ctx { clock: clock.clone(), ..host::ctx(Arc::new(Silent), Arc::new(Silent)) };
        let requests = Arc::default();
        let port = serve(items(scenario, "answers").iter().map(Answer::of).collect(), Arc::clone(&requests));
        let text = |name: &str| scenario.get(name).unwrap().as_str();
        let base_url = text("baseUrl").unwrap().replace("HOST", &format!("127.0.0.1:{port}"));
        let repository = ClerkRepository::new(ctx, text("secretKey").map(str::to_owned), Some(base_url));

        let outcome = match call(&repository, text("method").unwrap(), items(scenario, "parameters")).await {
            Ok(value) => JsObject::new().with("ok", value),
            Err(error) => JsObject::new().with("error", list([error.class(), error.message()])),
        };

        let actual = JsObject::new()
            .with("outcome", outcome)
            .with("requests", list(std::mem::take(&mut *requests.lock().unwrap())))
            .with("pauses", list(clock.0.lock().unwrap().iter().copied()));
        for (name, value) in actual.iter() {
            assert_eq!(stringify(value), stringify(scenario.get(name).unwrap()), "{name} of {scenario:?}");
        }
    }
}
