use std::time::Duration;

use async_trait::async_trait;
use component::Result;
use futures::stream::{self, StreamExt};
use http_server::server::{App, Next, Pipeline, Reply, Request, Route};
use js_compat::{JsValue, json_parse};
use sha2::{Digest, Sha256};

use super::exchange::{exchange, serve};
use super::fixture::{bytes, document, lines};
use super::routing::text;

struct NoRoutes;

#[async_trait]
impl Pipeline<()> for NoRoutes {
    async fn intercept(&self, _: &Route<()>, request: Request, _: Next<'_, ()>) -> Result<Reply> {
        panic!("routed {}", request.target)
    }
}

/// Header names in lower case, in alphabetical order and without the date.
fn head(bytes: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(bytes);
    let mut lines = text.trim_end().split("\r\n");
    let status = lines.next().unwrap().to_owned();
    let mut headers: Vec<_> = lines
        .map(|line| line.split_once(": ").unwrap())
        .map(|(name, value)| format!("{}: {value}", name.to_lowercase()))
        .filter(|header| !header.starts_with("date: "))
        .collect();
    headers.sort();
    [vec![status], headers].concat()
}

fn split(response: &[u8]) -> (&[u8], &[u8]) {
    let end = response.windows(4).position(|window| window == b"\r\n\r\n").expect("a head") + 4;
    response.split_at(end)
}

async fn replay(line: &str, address: std::net::SocketAddr) -> Option<String> {
    let recorded = json_parse(line).unwrap();
    let request = text(&recorded, "request");
    let actual = exchange(address, &bytes(request), Duration::from_secs(10)).await;
    let (actual_head, body) = split(&actual.response);
    let digest: String = Sha256::digest(body).iter().map(|byte| format!("{byte:02x}")).collect();
    let size = recorded.get("size").and_then(JsValue::as_f64).unwrap() as usize;
    let expected = (head(&bytes(text(&recorded, "head"))), size, text(&recorded, "digest").to_owned());
    let actual = (head(actual_head), body.len(), digest);
    let first_line = request.lines().next().unwrap();
    (actual != expected).then(|| format!("{first_line}\nexpected {expected:?}\nactual   {actual:?}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn serves_the_swagger_ui_like_nest() {
    let title = "yucca <API> $& Documentation";
    let app = App::new(Vec::new(), NoRoutes).prefix("/api").swagger(document("yucca-api-client"), title);
    let (_server, address) = serve(app).await;
    let played = stream::iter(lines("swagger.jsonl.gz")).map(|line| async move { replay(&line, address).await });
    let outcomes: Vec<_> = played.buffer_unordered(16).collect().await;
    let mismatches: Vec<_> = outcomes.iter().flatten().map(String::as_str).collect();
    assert!(mismatches.is_empty(), "{} of {}\n{}", mismatches.len(), outcomes.len(), mismatches.join("\n"));
    assert!(outcomes.len() > 180);
}
