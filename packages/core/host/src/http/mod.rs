//! `fetch` as Node 26 has it, over HTTP/1.1 and HTTP/2.

mod connection;
mod decode;
mod errors;
mod headers;
mod http2;
mod parser;
mod pool;
mod request;
mod tls;

use std::future::pending;
use std::net::IpAddr;
use std::path::Path;
use std::time::Duration;

use async_trait::async_trait;
use bytes::Bytes;
use component::{Error, HttpClient, HttpRequest, HttpResponse, OpenResponse, Result};
use js_compat::urls::JsUrl;
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;

use self::connection::{Broken, Connection, Exchange, Io, Kept};
use self::decode::Decoders;
use self::errors::{SocketInfo, abandoned, connect_timeout, failed, invalid_url, terminated};
use self::http2::{Incoming, Refused, Session};
use self::parser::Head;
use self::pool::{Free, Pool};
use self::request::{Fetch, Wire, has_credentials, latin1};
use crate::net::connect_recording;
use crate::system_error::stream_error;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const EXTRA_CERTIFICATES: &str = "NODE_EXTRA_CA_CERTS";
const MAX_REDIRECTS: usize = 20;

const BAD_PORTS: [u16; 82] = [
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110,
    111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
    540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
    6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
];

pub struct NativeHttp {
    pool: Pool,
    tls: TlsConnector,
    is_loopback_only: bool,
}

fn is_loopback(host: &str) -> bool {
    host == "localhost" || host.parse::<IpAddr>().is_ok_and(|address| address.is_loopback())
}

impl Default for NativeHttp {
    fn default() -> Self {
        Self::new()
    }
}

enum Answer {
    Http1 { id: u64, exchange: Box<Exchange> },
    Http2(Box<Incoming>),
}

/// A connection that is given back only once the next request has been sent.
type Returned = Option<(String, u64, Kept)>;

impl NativeHttp {
    pub fn new() -> Self {
        let extra = std::env::var_os(EXTRA_CERTIFICATES).filter(|path| !path.is_empty());
        Self::trusting(extra.as_deref().map(Path::new))
    }

    /// Accepts servers vouched for by a certificate of the file, as well as those that have one of a public authority.
    pub fn trusting(certificates: Option<&Path>) -> Self {
        Self { pool: Pool::default(), tls: tls::connector(certificates), is_loopback_only: false }
    }

    /// Refuses other machines before it connects or looks up a name, also when a redirect leads there. For tests.
    pub fn loopback_only(self) -> Self {
        Self { is_loopback_only: true, ..self }
    }

    async fn fetch(&self, mut fetch: Fetch, follows: bool) -> Result<OpenResponse> {
        let (mut redirects, mut returned, mut is_retried) = (0, None, false);
        loop {
            let (head, answer) = self.dispatch(&fetch, std::mem::take(&mut returned)).await.map_err(failed)?;
            if head.status == 407 {
                return Err(failed(Error::plain("")));
            }
            if head.status == 421 && !is_retried {
                (returned, is_retried) = (self.pool.abandon(&fetch.url.origin(), answer), true);
                continue;
            }
            if !(follows && matches!(head.status, 301 | 302 | 303 | 307 | 308)) {
                return self.respond(&fetch, head, answer);
            }
            let Some(location) = header(&head, "location") else {
                return self.cut(&fetch, head, answer).map(Into::into);
            };
            let target = target_of(&fetch.url, &location).map_err(failed)?;
            if redirects == MAX_REDIRECTS {
                return Err(failed(Error::plain("redirect count exceeded")));
            }
            if has_credentials(&target) {
                return Err(failed(Error::plain("cross origin not allowed for request mode \"cors\"")));
            }
            returned = self.pool.abandon(&fetch.url.origin(), answer);
            fetch.redirect(head.status, target);
            (redirects, is_retried) = (redirects + 1, false);
        }
    }

    async fn dispatch(&self, fetch: &Fetch, returned: Returned) -> Result<(Head, Answer)> {
        check_scheme(&fetch.url)?;
        let wire = fetch.wire()?;
        let origin = fetch.url.origin();
        let free = self.connection(&origin, &fetch.url).await;
        if let Some((origin, id, kept)) = returned {
            self.pool.keep(&origin, id, kept);
        }
        let free = free?;
        if wire.never_settles(fetch.body.is_some()) {
            return pending().await;
        }
        match free {
            Free::Http1(id, connection) => {
                let (head, exchange) = Exchange::start(connection, wire).await?;
                Ok((head, Answer::Http1 { id, exchange: Box::new(exchange) }))
            }
            Free::Http2(session) => self.dispatch_http2(&fetch.url, &origin, session, &wire).await,
        }
    }

    async fn dispatch_http2(&self, url: &JsUrl, origin: &str, session: Session, wire: &Wire) -> Result<(Head, Answer)> {
        let answered = match session.send(wire).await {
            Err(Refused::Unprocessed(_)) => match self.open(origin, url).await? {
                Free::Http2(session) => session.send(wire).await,
                Free::Http1(id, connection) => {
                    let (head, exchange) = Exchange::start(connection, wire.clone()).await?;
                    return Ok((head, Answer::Http1 { id, exchange: Box::new(exchange) }));
                }
            },
            answered => answered,
        };
        match answered {
            Ok((head, incoming)) => Ok((head, Answer::Http2(Box::new(incoming)))),
            Err(Refused::Unprocessed(error) | Refused::Failed(error)) => Err(error),
        }
    }

    async fn connection(&self, origin: &str, url: &JsUrl) -> Result<Free> {
        if let Some(free) = self.pool.take(origin) {
            return Ok(free);
        }
        if url.protocol() != "https:" {
            return self.open(origin, url).await;
        }
        let _probe = self.pool.probe(origin).await;
        match self.pool.take(origin) {
            Some(free @ Free::Http2(_)) => Ok(free),
            _ => self.open(origin, url).await,
        }
    }

    async fn open(&self, origin: &str, url: &JsUrl) -> Result<Free> {
        let host = url.hostname().trim_start_matches('[').trim_end_matches(']');
        if self.is_loopback_only && !is_loopback(host) {
            return Err(Error::plain(format!("{host} is not on this machine, and tests may not reach another one")));
        }
        let is_secure = url.protocol() == "https:";
        let port = url.port().parse().unwrap_or(if is_secure { 443 } else { 80 });
        let mut attempted = Vec::new();
        let connecting = async {
            let stream = connect_recording(host, port, &mut attempted).await?;
            self.greet(origin, stream, host, is_secure).await
        };
        match timeout(CONNECT_TIMEOUT, connecting).await {
            Ok(Err(error)) if has_timed_out(&error) => {
                Err(connect_timeout(&attempted, host, port, CONNECT_TIMEOUT.as_millis()).with_cause(error))
            }
            Ok(opened) => opened,
            Err(_) => Err(connect_timeout(&attempted, host, port, CONNECT_TIMEOUT.as_millis())),
        }
    }

    async fn greet(&self, origin: &str, stream: TcpStream, host: &str, is_secure: bool) -> Result<Free> {
        let failed = |error: std::io::Error| stream_error(&error, "connect");
        let (local, remote) = (stream.local_addr().map_err(failed)?, stream.peer_addr().map_err(failed)?);
        let info = SocketInfo { local, remote, written: 0, read: 0 };
        let stream: Box<dyn Io> = if is_secure {
            let secured = tls::secure(&self.tls, stream, host, info.remote.port()).await?;
            if tls::speaks_http2(&secured) {
                let session = Session::start(Box::new(secured), info).await?;
                self.pool.share(origin, session.clone());
                return Ok(Free::Http2(session));
            }
            self.pool.learn_http1(origin);
            Box::new(secured)
        } else {
            Box::new(stream)
        };
        Ok(Free::Http1(self.pool.next_id(), Connection::new(stream, info)))
    }

    fn respond(&self, fetch: &Fetch, head: Head, answer: Answer) -> Result<OpenResponse> {
        let unread = Unread { pool: self.pool.clone(), origin: fetch.url.origin(), answer: Some(answer) };
        if fetch.method == "HEAD" || matches!(head.status, 204 | 205 | 304) {
            return Ok(response(fetch, head, Vec::new()).into());
        }
        let decoders = Decoders::of(header(&head, "content-encoding").as_deref()).map_err(failed)?;
        let HttpResponse { status, status_text, url, headers, .. } = response(fetch, head, Vec::new());
        Ok(OpenResponse { status, status_text, url, headers, body: Box::pin(unread.read(decoders)) })
    }

    /// A redirect without a location: fetch gives it back after it dropped the connection.
    fn cut(&self, fetch: &Fetch, head: Head, answer: Answer) -> Result<HttpResponse> {
        let decoders = Decoders::of(header(&head, "content-encoding").as_deref()).map_err(failed)?;
        let Answer::Http1 { id, exchange } = answer else { return Err(terminated(abandoned())) };
        let (body, kept) = exchange.arrived().ok_or_else(|| terminated(abandoned()))?;
        self.pool.give_back(kept.map(|kept| (fetch.url.origin(), id, kept)));
        Ok(response(fetch, head, decoders.decode(body, true).map_err(terminated)?))
    }
}

/// A body nobody has asked for yet. Dropping it drops its connection, unless nothing more was to come.
struct Unread {
    pool: Pool,
    origin: String,
    answer: Option<Answer>,
}

impl Unread {
    async fn read(mut self, decoders: Decoders) -> Result<Bytes> {
        let received = match self.answer.take() {
            Some(answer) => self.pool.receive(&self.origin, answer).await,
            None => Ok(Vec::new()),
        };
        let body = match received {
            Ok(body) if decoders.is_empty() => body,
            Ok(body) => decoders.decode(body, true).map_err(terminated)?,
            Err(Broken { received, cause }) => {
                return Err(terminated(decoders.decode(received, false).err().unwrap_or(cause)));
            }
        };
        Ok(body.into())
    }
}

impl Drop for Unread {
    fn drop(&mut self) {
        if let Some(answer) = self.answer.take() {
            self.pool.give_back(self.pool.abandon(&self.origin, answer));
        }
    }
}

impl Pool {
    async fn receive(&self, origin: &str, answer: Answer) -> Result<Vec<u8>, Broken> {
        match answer {
            Answer::Http1 { id, exchange } => {
                let (body, kept) = exchange.body().await?;
                self.give_back(kept.map(|kept| (origin.to_owned(), id, kept)));
                Ok(body)
            }
            Answer::Http2(mut incoming) => {
                let body = incoming.body().await;
                self.rest(origin, incoming.session());
                body
            }
        }
    }

    fn abandon(&self, origin: &str, answer: Answer) -> Returned {
        match answer {
            Answer::Http1 { id, exchange } => {
                let (_, kept) = exchange.arrived()?;
                Some((origin.to_owned(), id, kept?))
            }
            Answer::Http2(incoming) => {
                self.rest(origin, incoming.session());
                None
            }
        }
    }

    fn give_back(&self, returned: Returned) {
        if let Some((origin, id, kept)) = returned {
            self.keep(&origin, id, kept);
        }
    }
}

fn has_timed_out(error: &Error) -> bool {
    error.errors().iter().any(|error| error.code() == Some("ETIMEDOUT"))
}

fn check_scheme(url: &JsUrl) -> Result<()> {
    let refusal = match url.protocol() {
        "http:" | "https:" => match url.port().parse() {
            Ok(port) if BAD_PORTS.contains(&port) => "bad port",
            _ => return Ok(()),
        },
        "about:" => "about scheme is not supported",
        "file:" => "not implemented... yet...",
        "blob:" => "invalid method",
        _ => "unknown scheme",
    };
    Err(Error::plain(refusal))
}

fn header(head: &Head, name: &str) -> Option<String> {
    let mut values = head.headers.iter().filter(|(known, _)| known == name).map(|(_, value)| value.as_str());
    let first = values.next()?.to_owned();
    Some(values.fold(first, |joined, value| joined + ", " + value))
}

fn target_of(current: &JsUrl, location: &str) -> Result<JsUrl> {
    let bytes: Vec<u8> = latin1(location).collect();
    let location = String::from_utf8_lossy(&bytes);
    if location.starts_with(['\t', ' ']) || location.ends_with(['\t', ' ']) {
        return Err(Error::type_error(format!("Cannot create property 'hash' on string '{location}'")));
    }
    let base = current.href();
    let mut target = JsUrl::join(base, &location).map_err(|_| invalid_url(&location, Some(base)))?;
    if target.hash().is_empty() {
        target.set_hash(current.hash());
    }
    if !matches!(target.protocol(), "http:" | "https:") {
        return Err(Error::plain("URL scheme must be a HTTP(S) scheme"));
    }
    Ok(target)
}

fn response(fetch: &Fetch, head: Head, body: Vec<u8>) -> HttpResponse {
    let href = fetch.url.href();
    HttpResponse {
        status: head.status,
        status_text: head.status_text,
        url: href.split_once('#').map_or(href, |(url, _)| url).to_owned(),
        headers: headers::sorted(head.headers),
        body: body.into(),
    }
}

#[async_trait]
impl HttpClient for NativeHttp {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse> {
        HttpClient::open(self, request).await?.read().await
    }

    async fn open(&self, request: HttpRequest) -> Result<OpenResponse> {
        let fetch = Fetch::new(&request)?;
        let signal = request.signal.unwrap_or_default();
        signal.throw_if_aborted()?;
        let opened = signal.race(self.fetch(fetch, request.follow_redirects)).await?;
        let OpenResponse { body, .. } = opened;
        Ok(OpenResponse { body: Box::pin(async move { signal.race(body).await }), ..opened })
    }
}
