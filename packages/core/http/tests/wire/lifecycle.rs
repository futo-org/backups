use std::io::ErrorKind;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use component::Result;
use futures::stream::{self, StreamExt};
use http::Method;
use http_server::server::{App, Reply, Request, Route, Server, ServerEvent, Unguarded};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Notify;
use tokio::time::{sleep, timeout};

use super::exchange::{self, exchange};

const SHORT: Duration = Duration::from_millis(200);
const LONG: Duration = Duration::from_secs(20);

async fn serve<R>(handler: impl Fn(Request) -> R + Send + Sync + 'static) -> (Server, SocketAddr)
where
    R: Future<Output = Result<Reply>> + Send + 'static,
{
    let routes = vec![Route::new(Method::GET, "/", "Controller.method", (), handler)];
    exchange::serve(App::new(routes, Unguarded)).await
}

const GET: &[u8] = b"GET / HTTP/1.1\r\nHost: a\r\n\r\n";

async fn send(address: SocketAddr) -> TcpStream {
    let mut stream = TcpStream::connect(address).await.unwrap();
    stream.write_all(GET).await.unwrap();
    stream
}

#[tokio::test(flavor = "multi_thread")]
async fn a_handler_outlives_its_client() {
    let (started, finished) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let signals = (started.clone(), finished.clone());
    let (_server, address) = serve(move |_| {
        let (started, finished) = signals.clone();
        async move {
            started.notify_one();
            sleep(SHORT).await;
            finished.notify_one();
            Ok(Reply::EMPTY)
        }
    })
    .await;
    let client = send(address).await;
    started.notified().await;
    drop(client);
    timeout(LONG, finished.notified()).await.unwrap();
}

struct OnDrop(Arc<Notify>);

impl Drop for OnDrop {
    fn drop(&mut self) {
        self.0.notify_one();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_event_stream_ends_with_its_client() {
    let dropped = Arc::new(Notify::new());
    let signal = dropped.clone();
    let (_server, address) = serve(move |_| {
        let guard = OnDrop(signal.clone());
        let events = stream::pending().map(move |event| {
            let _ = &guard;
            event
        });
        std::future::ready(Ok(Reply::Events(events.boxed())))
    })
    .await;
    let mut client = send(address).await;
    assert!(client.read_buf(&mut Vec::new()).await.unwrap() > 0);
    assert!(timeout(SHORT, dropped.notified()).await.is_err());
    drop(client);
    timeout(LONG, dropped.notified()).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn an_idle_connection_is_closed_after_six_seconds() {
    let (_server, address) = serve(|_| std::future::ready(Ok(Reply::EMPTY))).await;
    let mut client = send(address).await;
    sleep(Duration::from_secs(2)).await;
    client.write_all(GET).await.unwrap();
    let last_request = Instant::now();
    client.read_to_end(&mut Vec::new()).await.unwrap();
    let elapsed = last_request.elapsed();
    assert!((5800..7000).contains(&elapsed.as_millis()), "{elapsed:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_slow_answer_is_not_idleness() {
    let (_server, address) = serve(|_| async {
        sleep(Duration::from_secs(7)).await;
        Ok("late".into())
    })
    .await;
    let exchange = exchange(address, GET, Duration::from_secs(8)).await;
    assert!(exchange.response.ends_with(b"\r\n\r\nlate"));
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_closes_idle_connections_and_waits_for_busy_ones() {
    let (server, address) = serve(|_| async {
        sleep(SHORT * 3).await;
        Ok("busy".into())
    })
    .await;
    let mut idle = TcpStream::connect(address).await.unwrap();
    let busy = tokio::spawn(exchange(address, GET, LONG));
    sleep(SHORT).await;
    timeout(LONG, server.stop()).await.unwrap();
    assert!(busy.await.unwrap().response.ends_with(b"\r\n\r\nbusy"));
    assert_eq!(idle.read_buf(&mut Vec::new()).await.unwrap(), 0);
    assert_eq!(TcpStream::connect(address).await.unwrap_err().kind(), ErrorKind::ConnectionRefused);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_panic_is_an_internal_error() {
    let (_server, address) = serve(|request: Request| async move {
        assert!(request.raw_body.is_some(), "never kept");
        Ok(Reply::Bytes(Bytes::new()))
    })
    .await;
    let exchange = exchange(address, GET, SHORT).await;
    assert!(exchange.response.starts_with(b"HTTP/1.1 500 "));
    assert!(exchange.response.ends_with(br#"{"statusCode":500,"message":"Internal server error"}"#));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_taken_port_is_an_error() {
    let app = || App::new(Vec::<Route<()>>::new(), Unguarded);
    let server = app().listen(0).unwrap();
    let again = app().listen(server.local_addr().port());
    assert_eq!(again.err().unwrap().kind(), ErrorKind::AddrInUse);
}

async fn seconds_until_closed(address: SocketAddr, request: &[u8]) -> f64 {
    let mut client = TcpStream::connect(address).await.unwrap();
    client.write_all(request).await.unwrap();
    let sent = Instant::now();
    let mut answer = Vec::new();
    timeout(LONG, client.read_to_end(&mut answer)).await.unwrap().unwrap();
    assert!(answer.starts_with(b"HTTP/1.1 404 "));
    sent.elapsed().as_secs_f64()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unfinished_body_does_not_hold_the_connection() {
    let (server, address) = serve(|_| std::future::ready(Ok(Reply::EMPTY))).await;
    let persistent = b"POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 9\r\n\r\nabc";
    let last = b"POST / HTTP/1.1\r\nHost: a\r\nConnection: close\r\nContent-Length: 9\r\n\r\nabc";
    let (persistent, last) =
        tokio::join!(seconds_until_closed(address, persistent), seconds_until_closed(address, last));
    assert!((5.8..7.0).contains(&persistent), "{persistent}");
    assert!(last < 2.0, "{last}");
    timeout(LONG, server.stop()).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_body_over_the_limit_is_refused_once_it_has_arrived() {
    let (_server, address) = serve(|_| std::future::ready(Ok(Reply::EMPTY))).await;
    let mut client = TcpStream::connect(address).await.unwrap();
    let head = "POST / HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\nContent-Length: 200000\r\n\r\n";
    client.write_all(head.as_bytes()).await.unwrap();
    client.write_all(&[b'1'; 150_000]).await.unwrap();
    let mut answer = Vec::new();
    assert!(timeout(SHORT, client.read_buf(&mut answer)).await.is_err());
    client.write_all(&[b'1'; 50_000]).await.unwrap();
    timeout(LONG, client.read_buf(&mut answer)).await.unwrap().unwrap();
    assert!(answer.starts_with(b"HTTP/1.1 413 "));
}

/// `node:http` lets the `keep-alive` that Nest puts on event streams win; hyper closes, and has to say so.
#[tokio::test(flavor = "multi_thread")]
async fn an_event_stream_on_a_closing_connection_says_close() {
    let (_server, address) = serve(|_| std::future::ready(Ok(Reply::Events(stream::empty().boxed())))).await;
    let request = b"GET / HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n";
    let exchange = exchange(address, request, LONG).await;
    let answer = String::from_utf8(exchange.response).unwrap().to_lowercase();
    let connection: Vec<_> = answer.lines().filter(|line| line.starts_with("connection:")).collect();
    assert_eq!((connection, exchange.is_closed), (vec!["connection: close"], true));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_head_request_runs_an_event_stream_until_the_client_leaves() {
    let (reached, dropped) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let signals = (reached.clone(), dropped.clone());
    let (_server, address) = serve(move |_| {
        let (reached, guard) = (signals.0.clone(), OnDrop(signals.1.clone()));
        let events = stream::iter(0..5).then(|index| async move {
            sleep(SHORT / 10).await;
            Ok(ServerEvent::new(index))
        });
        let last = stream::once(async move {
            reached.notify_one();
            let _guard = guard;
            std::future::pending().await
        });
        std::future::ready(Ok(Reply::Events(events.chain(last).boxed())))
    })
    .await;
    let mut client = TcpStream::connect(address).await.unwrap();
    client.write_all(b"HEAD / HTTP/1.1\r\nHost: a\r\n\r\n").await.unwrap();
    timeout(LONG, reached.notified()).await.unwrap();
    assert!(timeout(SHORT, dropped.notified()).await.is_err());
    drop(client);
    timeout(LONG, dropped.notified()).await.unwrap();
}
