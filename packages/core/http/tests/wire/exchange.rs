use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use http_server::server::{App, Server};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// Not through `App::listen`: macOS lets another process take the loopback side of a port held on every address.
pub async fn serve<T: Send + Sync + 'static>(app: App<T>) -> (Server, SocketAddr) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST.to_ipv6_mapped(), 0)).await.unwrap();
    let server = app.serve(listener).unwrap();
    let address = server.local_addr();
    (server, address)
}

pub struct Exchange {
    pub response: Vec<u8>,
    pub is_closed: bool,
}

pub async fn exchange(address: SocketAddr, request: &[u8], quiet: Duration) -> Exchange {
    let mut stream = TcpStream::connect(address).await.unwrap();
    let (mut reader, mut writer) = stream.split();
    let mut response = Vec::new();
    let read = async {
        loop {
            match tokio::time::timeout(quiet, reader.read_buf(&mut response)).await {
                Err(_) => return false,
                Ok(Ok(0) | Err(_)) => return true,
                Ok(Ok(_)) => {}
            }
        }
    };
    let write = async {
        drop(writer.write_all(request).await);
    };
    let (is_closed, ()) = tokio::join!(read, write);
    Exchange { response, is_closed }
}

/// A response in a form that does not depend on the time, the case of header names or how the body was chunked.
#[derive(Clone, Debug, PartialEq)]
pub struct Message {
    pub status: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

fn split_once<'a>(bytes: &'a [u8], separator: &[u8]) -> Option<(&'a [u8], &'a [u8])> {
    let index = bytes.windows(separator.len()).position(|window| window == separator)?;
    Some((&bytes[..index], &bytes[index + separator.len()..]))
}

fn latin1(bytes: &[u8]) -> String {
    bytes.iter().copied().map(char::from).collect()
}

/// A stream that is still open has no last chunk yet.
fn take_chunks(mut bytes: &[u8]) -> (Vec<u8>, &[u8]) {
    let mut body = Vec::new();
    while let Some((size, rest)) = split_once(bytes, b"\r\n") {
        let size = usize::from_str_radix(&latin1(size), 16).unwrap();
        body.extend_from_slice(&rest[..size]);
        bytes = &rest[size + 2..];
        if size == 0 {
            return (body, bytes);
        }
    }
    body.extend_from_slice(b"(open)");
    (body, bytes)
}

fn parse_header(line: &str) -> (String, String) {
    let (name, value) = line.split_once(':').unwrap_or((line, ""));
    let name = name.to_lowercase();
    let value = if name == "date" { "now" } else { value.trim_start() };
    (name, value.to_owned())
}

pub fn messages(mut bytes: &[u8], is_head: bool) -> Vec<Message> {
    let mut messages = Vec::new();
    while let Some((head, after)) = split_once(bytes, b"\r\n\r\n") {
        let head = latin1(head);
        let mut lines = head.split("\r\n");
        let status = lines.next().unwrap_or_default().to_owned();
        let headers: Vec<_> = lines.map(parse_header).collect();
        let header = |name: &str| headers.iter().find(|(known, _)| known == name).map(|(_, value)| value.as_str());
        let (body, after) = match (header("content-length"), header("transfer-encoding")) {
            _ if is_head => (Vec::new(), after),
            (Some(length), _) => {
                let (body, after) = after.split_at(length.parse().unwrap());
                (body.to_vec(), after)
            }
            (None, Some("chunked")) => take_chunks(after),
            _ => (Vec::new(), after),
        };
        messages.push(Message { status, headers, body: String::from_utf8_lossy(&body).into_owned() });
        bytes = after;
    }
    assert_eq!(latin1(bytes), "", "unparsed remainder");
    messages
}
