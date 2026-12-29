use std::time::Duration;

use component::{HttpClient, HttpRequest};
use host::NativeHttp;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::timeout;

async fn serve(answer: String) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        assert_ne!(stream.read(&mut [0; 4096]).await.unwrap(), 0);
        stream.write_all(answer.as_bytes()).await.unwrap();
    });
    port
}

fn redirect(location: &str) -> String {
    format!("HTTP/1.1 302 Found\r\nlocation: {location}\r\ncontent-length: 0\r\n\r\n")
}

async fn get(url: String) -> Result<u16, String> {
    let client = NativeHttp::new().loopback_only();
    let request =
        HttpRequest { method: "GET", url, headers: Vec::new(), body: None, signal: None, follow_redirects: true };
    let answer = timeout(Duration::from_millis(400), client.send(request)).await.expect("no connection is attempted");
    answer
        .map(|response| response.status)
        .map_err(|error| error.cause().map(|cause| cause.message().to_owned()).unwrap_or_default())
}

fn refusal(host: &str) -> Result<u16, String> {
    Err(format!("{host} is not on this machine, and tests may not reach another one"))
}

#[tokio::test]
async fn other_machines_are_refused_before_a_connection() {
    for host in ["192.0.2.1", "[2001:db8::1]", "backups.invalid", "localhost.invalid", "0.0.0.0"] {
        for scheme in ["http", "https"] {
            let expected = refusal(host.trim_matches(['[', ']']));
            assert_eq!(get(format!("{scheme}://{host}/")).await, expected);
        }
    }
}

#[tokio::test]
async fn a_redirect_to_another_machine_is_refused() {
    let port = serve(redirect("http://192.0.2.1/")).await;
    assert_eq!(get(format!("http://127.0.0.1:{port}/")).await, refusal("192.0.2.1"));
}

#[tokio::test]
async fn this_machine_is_reached() {
    let target = serve("HTTP/1.1 204 No Content\r\n\r\n".to_owned()).await;
    let port = serve(redirect(&format!("http://127.0.0.1:{target}/"))).await;
    assert_eq!(get(format!("http://localhost:{port}/")).await, Ok(204));
}
