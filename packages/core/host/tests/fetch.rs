//! Replays what Node's `fetch` sent to a scripted server and made of its answers.

mod support;

use std::collections::VecDeque;
use std::io::ErrorKind;
use std::net::Shutdown;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::StreamExt;
use futures::future::join_all;
use host::NativeHttp;
use js_compat::{JsArray, JsObject, JsValue, json_parse, stringify};
use socket2::SockRef;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio::time::{sleep, timeout};

use support::{bytes, cases, latin1, list, millis, perform, text, without_class};

const PATIENCE: Duration = Duration::from_secs(20);

#[derive(Clone)]
struct Scripted {
    answers: Arc<Mutex<VecDeque<JsValue>>>,
    received: Arc<Mutex<Vec<(usize, String)>>>,
}

fn complete(received: &[u8]) -> Option<usize> {
    let end = received.windows(4).position(|window| window == b"\r\n\r\n")?;
    let head = latin1(&received[..end]).to_ascii_lowercase();
    let declared = head.split("\r\n").find_map(|line| line.strip_prefix("content-length: "));
    let digits = declared.map(|value| value.split(|character: char| !character.is_ascii_digit()).next().unwrap());
    let length = end + 4 + digits.and_then(|digits| digits.parse::<usize>().ok()).unwrap_or(0);
    (received.len() >= length).then_some(length)
}

/// One connection of the server, which a reset has to drop while it is being read.
struct Accepted {
    stream: TcpStream,
    is_reset: Notify,
}

impl Accepted {
    /// Nothing after a reset, and no bytes at the end.
    async fn read(&self, chunk: &mut [u8]) -> Option<usize> {
        loop {
            tokio::select! {
                () = self.is_reset.notified() => return None,
                ready = self.stream.readable() => if ready.is_err() { return Some(0) },
            }
            match self.stream.try_read(chunk) {
                Err(error) if error.kind() == ErrorKind::WouldBlock => {}
                read => return Some(read.unwrap_or(0)),
            }
        }
    }

    async fn write(&self, mut bytes: &[u8]) {
        while !bytes.is_empty() && self.stream.writable().await.is_ok() {
            match self.stream.try_write(bytes) {
                Ok(count) => bytes = &bytes[count..],
                Err(error) if error.kind() == ErrorKind::WouldBlock => {}
                Err(_) => return,
            }
        }
    }

    fn end(&self) {
        let _ = SockRef::from(&self.stream).shutdown(Shutdown::Write);
    }

    fn reset(&self) {
        SockRef::from(&self.stream).set_linger(Some(Duration::ZERO)).unwrap();
        self.is_reset.notify_one();
    }

    async fn respond(self: Arc<Self>, answer: JsValue) {
        let pause = millis(&answer, "pause").unwrap_or(Duration::from_millis(20));
        for (index, part) in list(answer.get("parts")).iter().enumerate() {
            sleep(if index > 0 { pause } else { Duration::ZERO }).await;
            self.write(&bytes(part.as_str().unwrap())).await;
        }
        match text(&answer, "then") {
            Some("end") => self.end(),
            Some("reset") => {
                sleep(pause).await;
                self.reset();
            }
            _ => {}
        }
    }
}

impl Scripted {
    async fn serve(self, listener: TcpListener, greeting: Option<String>) {
        let mut ended = Vec::new();
        for connection in 0..usize::MAX {
            let (stream, _) = listener.accept().await.unwrap();
            stream.set_nodelay(true).unwrap();
            let accepted = Arc::new(Accepted { stream, is_reset: Notify::new() });
            match greeting.as_deref() {
                Some("reset") => accepted.reset(),
                Some(_) => {
                    accepted.end();
                    ended.push(accepted);
                }
                None => drop(tokio::spawn(self.clone().converse(connection, accepted))),
            }
        }
    }

    async fn converse(self, connection: usize, accepted: Arc<Accepted>) {
        let mut received = Vec::new();
        let mut chunk = vec![0; 64 * 1024];
        loop {
            let Some(count) = accepted.read(&mut chunk).await else { return };
            if count == 0 {
                return accepted.end();
            }
            received.extend_from_slice(&chunk[..count]);
            while let Some(length) = complete(&received) {
                let request = latin1(&received.drain(..length).collect::<Vec<_>>());
                self.received.lock().unwrap().push((connection, request));
                if let Some(answer) = self.answers.lock().unwrap().pop_front() {
                    tokio::spawn(accepted.clone().respond(answer));
                }
            }
        }
    }
}

struct Ports(Vec<(String, u16)>);

impl Ports {
    fn real(&self, value: &JsValue) -> JsValue {
        let text = stringify(value).unwrap();
        json_parse(&self.0.iter().fold(text, |text, (name, port)| text.replace(name, &port.to_string()))).unwrap()
    }

    /// The oracle keeps no trace of the ports, which differ in every run.
    fn anonymous(&self, value: &JsValue) -> String {
        let text = stringify(value).unwrap();
        self.0.iter().fold(without_local_port(&text), |text, (name, port)| {
            text.replace(&format!("\":{port}"), &format!("\":\"{name}\""))
                .replace(&format!(":{port}"), &format!(":{name}"))
                .replace(&format!("[\"port\",{port}]"), &format!("[\"port\",\"{name}\"]"))
        })
    }
}

fn without_local_port(text: &str) -> String {
    let mut parts = text.split("\"localPort\":");
    let first = parts.next().unwrap().to_owned();
    parts.fold(first, |text, part| {
        text + "\"localPort\":\"{local}\"" + part.trim_start_matches(|character: char| character.is_ascii_digit())
    })
}

async fn closed_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port()
}

fn is_concurrent(case: &JsValue) -> bool {
    case.get("concurrent").and_then(JsValue::as_bool) == Some(true)
}

async fn play(case: &JsValue) -> Option<String> {
    let mut ports = Ports(vec![("{closed}".to_owned(), closed_port().await)]);
    let mut listeners = Vec::new();
    for index in 0..list(case.get("servers")).len() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        ports.0.push((format!("{{{index}}}"), listener.local_addr().unwrap().port()));
        listeners.push(listener);
    }
    let mut servers = Vec::new();
    let mut serving = Vec::new();
    for (server, listener) in list(case.get("servers")).iter().zip(listeners) {
        let server = ports.real(server);
        let scripted =
            Scripted { answers: Arc::new(Mutex::new(list(server.get("answers")).into())), received: Arc::default() };
        serving.push(tokio::spawn(scripted.clone().serve(listener, text(&server, "greeting").map(str::to_owned))));
        servers.push(scripted);
    }
    let client = NativeHttp::new();
    let requests: Vec<JsValue> = list(case.get("requests")).iter().map(|request| ports.real(request)).collect();
    let hangs = case.get("hangs").is_some();
    let mut outcomes = Vec::new();
    if is_concurrent(case) {
        outcomes = join_all(requests.into_iter().map(|request| perform(&client, request))).await;
    } else {
        for request in requests {
            let limit = if hangs { Duration::from_secs(2) } else { PATIENCE };
            let Ok(outcome) = timeout(limit, perform(&client, request)).await else {
                return (!hangs).then(|| "hangs".to_owned());
            };
            outcomes.push(outcome);
        }
    }
    sleep(Duration::from_millis(50)).await;
    serving.iter().for_each(tokio::task::JoinHandle::abort);
    if hangs {
        return Some("does not hang".to_owned());
    }
    difference(case, &ports, outcomes, &servers)
}

fn difference(case: &JsValue, ports: &Ports, outcomes: Vec<JsValue>, servers: &[Scripted]) -> Option<String> {
    let expected = list(case.get("outcomes")).iter().map(without_class).collect::<Vec<_>>();
    let actual = outcomes.iter().map(|outcome| ports.anonymous(outcome)).collect::<Vec<_>>();
    if expected != actual {
        return Some(format!("expected {}\n  actual {}", expected.join("\n           "), actual.join("\n         ")));
    }
    for (scripted, expected) in servers.iter().zip(list(case.get("received"))) {
        let mut received = scripted.received.lock().unwrap().clone();
        if is_concurrent(case) {
            received.sort();
        }
        let received = received
            .iter()
            .map(|(connection, request)| {
                JsObject::new().with("connection", *connection as f64).with("request", request.as_str()).into()
            })
            .collect::<JsArray>();
        let (expected, actual) = (stringify(&expected).unwrap(), ports.anonymous(&JsValue::Array(received)));
        if expected != actual {
            return Some(format!("expected {expected}\n  received {actual}"));
        }
    }
    None
}

/// `FETCH_CASES` replaces the fixture with a larger one.
#[tokio::test(flavor = "multi_thread")]
async fn requests_and_outcomes_are_those_of_node() {
    let cases = cases("fetch.jsonl.gz", "FETCH_CASES");
    assert!(cases.len() > 700);
    let played = futures::stream::iter(&cases).map(async |case| Some((text(case, "name")?, play(case).await?)));
    let different: Vec<_> = played.buffer_unordered(16).filter_map(async |difference| difference).collect().await;
    let described = different.iter().take(12).map(|(name, difference)| format!("{name}\n  {difference}"));
    assert!(different.is_empty(), "{} differ\n{}", different.len(), described.collect::<Vec<_>>().join("\n"));
}
