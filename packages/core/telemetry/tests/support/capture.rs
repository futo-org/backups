use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use js_compat::JsValue;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use super::{array, flag, number};

pub struct CapturedRequest {
    pub signal: &'static str,
    pub method: String,
    pub path: String,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

#[derive(Default)]
struct Shared {
    requests: Vec<CapturedRequest>,
    planned: HashMap<&'static str, Vec<JsValue>>,
}

pub struct CaptureServer {
    pub origin: String,
    shared: Arc<Mutex<Shared>>,
    accepting: JoinHandle<()>,
}

impl CaptureServer {
    pub async fn start(responses: Option<&JsValue>) -> Self {
        let planned = ["logs", "metrics"].map(|signal| {
            let mut planned = responses.map(|responses| array(responses, signal).to_vec()).unwrap_or_default();
            planned.reverse();
            (signal, planned)
        });
        let shared = Arc::new(Mutex::new(Shared { requests: Vec::new(), planned: planned.into() }));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let state = shared.clone();
        let accepting = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(serve(stream, state.clone()));
            }
        });
        Self { origin, shared, accepting }
    }

    pub fn finish(self) -> Vec<CapturedRequest> {
        self.accepting.abort();
        std::mem::take(&mut self.shared.lock().unwrap().requests)
    }
}

async fn serve(stream: TcpStream, shared: Arc<Mutex<Shared>>) {
    let mut stream = BufReader::new(stream);
    while let Some(request) = read_request(&mut stream).await {
        let plan = {
            let mut shared = shared.lock().unwrap();
            let plan = shared.planned.get_mut(request.signal).and_then(Vec::pop).unwrap_or_default();
            shared.requests.push(request);
            plan
        };
        if flag(&plan, "reset") {
            return;
        }
        if flag(&plan, "hang") {
            std::future::pending::<()>().await;
        }
        if stream.write_all(response(&plan).as_bytes()).await.is_err() {
            return;
        }
    }
}

fn response(plan: &JsValue) -> String {
    let status = number(plan, "status").unwrap_or(200.0) as u16;
    let reason = http::StatusCode::from_u16(status).unwrap().canonical_reason().unwrap_or("unknown");
    let mut response = format!("HTTP/1.1 {status} {reason}\r\n");
    if let Some(headers) = plan.get("headers").and_then(JsValue::as_object) {
        for (name, value) in headers.iter() {
            response.push_str(&format!("{name}: {}\r\n", value.as_str().unwrap()));
        }
    }
    if status != 204 {
        response.push_str("content-length: 0\r\n");
    }
    response + "\r\n"
}

async fn read_request(stream: &mut BufReader<TcpStream>) -> Option<CapturedRequest> {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(stream.read_u8().await.ok()?);
    }
    let head = String::from_utf8_lossy(&head).into_owned();
    let mut lines = head.lines();
    let mut request_line = lines.next()?.split(' ');
    let headers: HashMap<_, _> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.to_lowercase(), value.trim().to_owned()))
        .collect();
    let mut body = vec![0; headers.get("content-length")?.parse().ok()?];
    stream.read_exact(&mut body).await.ok()?;
    let method = request_line.next()?.to_owned();
    let path = request_line.next()?.to_owned();
    let signal = if path.contains("metrics") { "metrics" } else { "logs" };
    Some(CapturedRequest { signal, method, path, headers, body })
}
