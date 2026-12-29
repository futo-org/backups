use std::io;
use std::net::SocketAddr;
use std::pin::{Pin, pin};
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};
use std::time::{Duration, UNIX_EPOCH};

use bytes::Bytes;
use http::header::{CONNECTION, DATE, EXPECT, HOST, HeaderName};
use http::request::Parts;
use http::{HeaderValue, Method, Response, StatusCode, Uri, Version};
use http_body::{Body as HttpBody, Frame, SizeHint};
use hyper::body::Incoming;
use hyper::ext::ReasonPhrase;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use js_compat::JsDate;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::time::{Instant, sleep_until};
use tokio_util::sync::CancellationToken;

use super::app::{Answer, App, Call};
use super::body::{BodyError, discard};
use super::head::{Head, HeaderList};
use super::reply::{Body, chunked_empty, empty};
use super::text::joined;

/// `node:http` waits a second longer than the five it announces.
pub(super) const KEEP_ALIVE_TIMEOUT: Duration = Duration::from_secs(6);
const HEADERS_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_HEADER_SIZE: usize = 16 * 1024;
const MAX_HEADERS: usize = 2000;

const METHODS: [&str; 34] = [
    "ACL",
    "BIND",
    "CHECKOUT",
    "COPY",
    "DELETE",
    "GET",
    "HEAD",
    "LINK",
    "LOCK",
    "M-SEARCH",
    "MERGE",
    "MKACTIVITY",
    "MKCALENDAR",
    "MKCOL",
    "MOVE",
    "NOTIFY",
    "OPTIONS",
    "PATCH",
    "POST",
    "PROPFIND",
    "PROPPATCH",
    "PURGE",
    "PUT",
    "QUERY",
    "REBIND",
    "REPORT",
    "SEARCH",
    "SOURCE",
    "SUBSCRIBE",
    "TRACE",
    "UNBIND",
    "UNLINK",
    "UNLOCK",
    "UNSUBSCRIBE",
];

/// Since when a connection has been waiting for its next request.
#[derive(Clone, Default)]
struct Idleness(Arc<Mutex<Option<Instant>>>);

impl Idleness {
    fn set(&self, since: Option<Instant>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = since;
    }

    fn since(&self) -> Option<Instant> {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Monitored {
    stream: TcpStream,
    idleness: Idleness,
}

impl AsyncRead for Monitored {
    fn poll_read(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let filled = buffer.filled().len();
        let polled = Pin::new(&mut self.stream).poll_read(context, buffer);
        if buffer.filled().len() > filled && self.idleness.since().is_some() {
            self.idleness.set(Some(Instant::now()));
        }
        polled
    }
}

impl AsyncWrite for Monitored {
    fn poll_write(mut self: Pin<&mut Self>, context: &mut Context<'_>, bytes: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(context, bytes)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        slices: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write_vectored(context, slices)
    }

    fn is_write_vectored(&self) -> bool {
        self.stream.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(context)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(context)
    }
}

/// A response body that starts the keep-alive timer once it has been sent. It never claims to have ended before it is
/// polled, because hyper would then move `Content-Length: 0` behind all other headers.
struct Tracked {
    body: Body,
    idleness: Idleness,
}

impl HttpBody for Tracked {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<io::Result<Frame<Bytes>>>> {
        Pin::new(&mut self.body).poll_frame(context)
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

impl Drop for Tracked {
    fn drop(&mut self) {
        self.idleness.set(Some(Instant::now()));
    }
}

fn has_token(parts: &Parts, name: &HeaderName, token: &str) -> bool {
    joined(&parts.headers, name)
        .is_some_and(|value| value.split(',').any(|part| js_compat::trim(part).eq_ignore_ascii_case(token)))
}

fn is_persistent(parts: &Parts) -> bool {
    match parts.version {
        Version::HTTP_11 => !has_token(parts, &CONNECTION, "close"),
        _ => has_token(parts, &CONNECTION, "keep-alive"),
    }
}

fn without_body(status: StatusCode, headers: HeaderList) -> Answer {
    (Head { status, headers }, chunked_empty())
}

/// The answers `node:http` gives by itself to requests it understands but does not pass on.
fn refusal(parts: &Parts) -> Option<Answer> {
    if parts.version != Version::HTTP_11 {
        return None;
    }
    if !parts.headers.contains_key(HOST) {
        let mut headers = HeaderList::default();
        headers.set_static(CONNECTION, "close");
        return Some(without_body(StatusCode::BAD_REQUEST, headers));
    }
    let expected = joined(&parts.headers, &EXPECT)?;
    let is_met = expected.to_ascii_lowercase().contains("100-continue");
    (!is_met).then(|| without_body(StatusCode::EXPECTATION_FAILED, HeaderList::default()))
}

fn now() -> JsDate {
    JsDate(UNIX_EPOCH.elapsed().unwrap_or_default().as_millis() as i64)
}

fn finish((head, body): Answer, is_persistent: bool) -> Response<Body> {
    let Head { status, mut headers } = head;
    headers.set(DATE, HeaderValue::from_str(&now().to_utc_string()).expect("a date is ASCII"));
    if !is_persistent {
        headers.set_static(CONNECTION, "close");
    } else if !headers.contains(&CONNECTION) {
        headers.set_static(CONNECTION, "keep-alive");
        headers.set_static(HeaderName::from_static("keep-alive"), "timeout=5");
    }
    respond(status, headers, body)
}

/// The reason phrases of `node:http` that differ from hyper's.
fn reason(status: StatusCode) -> Option<&'static [u8]> {
    match status.as_u16() {
        203 => Some(b"Non-Authoritative Information"),
        418 => Some(b"I'm a Teapot"),
        509 => Some(b"Bandwidth Limit Exceeded"),
        _ => None,
    }
}

fn respond(status: StatusCode, headers: HeaderList, body: Body) -> Response<Body> {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    if let Some(reason) = reason(status) {
        response.extensions_mut().insert(ReasonPhrase::from_static(reason));
    }
    *response.headers_mut() = headers.into_map();
    response
}

/// What `node:http` writes when it cannot make sense of a request.
fn protocol_error(status: StatusCode) -> Response<Body> {
    let mut headers = HeaderList::default();
    headers.set_static(CONNECTION, "close");
    respond(status, headers, empty())
}

fn is_ascii(target: &Uri) -> bool {
    target.path_and_query().is_none_or(|target| target.as_str().is_ascii())
}

/// `None` closes the connection without an answer.
async fn serve<T: Send + Sync + 'static>(
    app: Arc<App<T>>,
    request: http::Request<Incoming>,
    peer: SocketAddr,
    closed: CancellationToken,
) -> Option<Response<Body>> {
    let (parts, body) = request.into_parts();
    if parts.method == Method::CONNECT {
        return None;
    }
    if !METHODS.contains(&parts.method.as_str()) || !is_ascii(&parts.uri) {
        return Some(protocol_error(StatusCode::BAD_REQUEST));
    }
    let is_persistent = is_persistent(&parts);
    if let Some(answer) = refusal(&parts) {
        tokio::spawn(discard(body, is_persistent));
        return Some(finish(answer, is_persistent));
    }
    match app.answer(Call::new(parts, peer.ip(), is_persistent, closed), body).await {
        Ok(answer) => Some(finish(answer?, is_persistent)),
        Err(BodyError::TimedOut) => Some(protocol_error(StatusCode::REQUEST_TIMEOUT)),
        Err(BodyError::Broken | BodyError::Rejected(_)) => Some(protocol_error(StatusCode::BAD_REQUEST)),
    }
}

/// Serves one connection until either side closes it, or until it is idle once `stopping`.
pub async fn run<T: Send + Sync + 'static>(
    app: Arc<App<T>>,
    stream: TcpStream,
    peer: SocketAddr,
    stopping: CancellationToken,
) {
    let idleness = Idleness::default();
    let closed = CancellationToken::new();
    let _guard = closed.clone().drop_guard();
    let service = service_fn(|request| {
        idleness.set(None);
        let (app, idleness, closed) = (app.clone(), idleness.clone(), closed.clone());
        async move {
            let response = serve(app, request, peer, closed).await.ok_or("connection refused")?;
            Ok::<_, &'static str>(response.map(|body| Tracked { body, idleness }))
        }
    });
    let stream = TokioIo::new(Monitored { stream, idleness: idleness.clone() });
    let connection = http1::Builder::new()
        .auto_date_header(false)
        .title_case_headers(true)
        .max_header_size(MAX_HEADER_SIZE)
        .max_headers(MAX_HEADERS)
        .timer(TokioTimer::new())
        .header_read_timeout(HEADERS_TIMEOUT)
        .serve_connection(stream, service);
    let mut connection = pin!(connection);
    loop {
        let deadline = idleness.since().map(|since| since + KEEP_ALIVE_TIMEOUT);
        let is_unchanged = || idleness.since().map(|since| since + KEEP_ALIVE_TIMEOUT) == deadline;
        let mut progress = pin!(std::future::poll_fn(|context| match connection.as_mut().poll(context) {
            Poll::Ready(_) => Poll::Ready(true),
            Poll::Pending if is_unchanged() => Poll::Pending,
            Poll::Pending => Poll::Ready(false),
        }));
        let is_over = tokio::select! {
            is_done = &mut progress => is_done,
            () = sleep_until(deadline.unwrap_or_else(Instant::now)), if deadline.is_some() => break,
            () = stopping.cancelled() => break,
        };
        if is_over {
            return;
        }
    }
    connection.as_mut().graceful_shutdown();
    drop(connection.await);
}
