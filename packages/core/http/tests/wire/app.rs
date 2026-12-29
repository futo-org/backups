use std::path::Path;
use std::time::Duration;

use async_trait::async_trait;
use component::{Error, Result};
use futures::StreamExt;
use futures::stream;
use http::header::{ACCEPT, ACCESS_CONTROL_ALLOW_ORIGIN, CONTENT_TYPE, COOKIE, ETAG, HeaderName, LAST_MODIFIED};
use http::{HeaderValue, Method};
use http_server::server::{
    App, CookieOptions, FileDownload, Next, Pipeline, Reply, Request, Route, SameSite, ServerEvent, Unguarded,
    parse_uuid,
};
use js_compat::{JsDate, JsObject, JsValue};

const CUSTOM: HeaderName = HeaderName::from_static("x-custom");
const KEPT: HeaderName = HeaderName::from_static("x-kept");
const TRAIL: HeaderName = HeaderName::from_static("x-trail");
const STATIC: HeaderName = HeaderName::from_static("x-static");

fn ok() -> JsObject {
    JsObject::new().with("ok", true)
}

fn exceptions() -> Vec<(&'static str, Error)> {
    let numbers = JsValue::Array(vec![1.into(), 2.into()].into());
    let list = JsValue::Array(vec!["a: b".into(), "c".into()].into());
    let list = JsObject::new().with("message", list).with("error", "Bad Request").with("statusCode", 400);
    let details = JsValue::Array(vec![JsObject::new().with("é", 1).into()].into());
    let details = JsObject::new().with("statusCode", 400).with("message", "Validation failed").with("errors", details);
    let bad_request = |body: JsObject| Error::http_with_body("BadRequestException", 400, "m", body);
    let visible = JsObject::new().with("statusCode", 409).with("message", "visible");
    vec![
        ("bad-request", Error::bad_request("m")),
        ("bad-request-default", Error::http_without_message("BadRequestException", 400, "Bad Request")),
        ("bad-request-empty", Error::bad_request("")),
        ("bad-request-list", bad_request(list)),
        ("bad-request-object", bad_request(details)),
        ("object-without-status", bad_request(JsObject::new().with("reason", "x"))),
        ("unauthorized", Error::unauthorized()),
        ("unauthorized-message", Error::unauthorized_with("Invalid access token")),
        ("forbidden", Error::forbidden("f")),
        ("not-found", Error::not_found("n")),
        ("conflict", Error::conflict("c")),
        ("gone", Error::gone("g")),
        ("payload-too-large", Error::payload_too_large("p")),
        ("internal", Error::internal_server_error("i")),
        ("not-implemented", Error::not_implemented("i")),
        ("bad-gateway", Error::bad_gateway("g")),
        ("unavailable", Error::service_unavailable("s")),
        ("text-body", Error::http_with_body("HttpException", 418, "teapot", "teapot")),
        ("list-body", Error::http_with_body("HttpException", 422, "", numbers)),
        ("error", Error::plain("secret")),
        ("type-error", Error::type_error("secret")),
        ("upstream", Error::plain("secret").with_upstream_status(418)),
        ("http-errors", Error::http_with_body("ConflictError", 409, "visible", visible)),
    ]
}

fn returns() -> Vec<(&'static str, JsValue)> {
    let object = JsObject::new()
        .with("a", JsValue::Undefined)
        .with("b", f64::NAN)
        .with("c", JsDate(0))
        .with("d", 1e21)
        .with("e", -0.0)
        .with("f", 0.1 + 0.2)
        .with("2", "two")
        .with("1", "one")
        .with("g", "<é😀\u{2028}>");
    vec![
        ("nothing", JsValue::Undefined),
        ("null", JsValue::Null),
        ("text", "hé <b>".into()),
        ("empty-text", "".into()),
        ("number", 5.into()),
        ("float", 1e21.into()),
        ("true", true.into()),
        ("false", false.into()),
        ("list", JsValue::Array(vec![1.into(), "a".into(), JsValue::Null].into())),
        ("empty-list", JsValue::Array(vec![].into())),
        ("date", JsDate(0).into()),
        ("object", object.into()),
        ("empty-object", JsObject::new().into()),
    ]
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn echo(request: &Request) -> JsObject {
    let header = |name| request.header(name).map_or(JsValue::Undefined, |value| value.into());
    let raw = request.raw_body.as_ref().map(|raw| {
        let digits = hex(raw);
        format!("{}{}", &digits[..digits.len().min(64)], raw.len())
    });
    JsObject::new()
        .with("method", request.method.as_str())
        .with("url", request.target.as_str())
        .with("path", request.path.as_str())
        .with("params", request.params.clone())
        .with("query", request.query.clone())
        .with("body", if request.body == JsValue::Undefined { "undefined".into() } else { request.body.clone() })
        .with("rawBody", raw.map_or(JsValue::Null, JsValue::from))
        .with("contentType", header(&CONTENT_TYPE))
        .with("accept", header(&ACCEPT))
        .with("custom", header(&CUSTOM))
}

fn set_cookies(request: &Request) -> Result<()> {
    let (response, now) = (&request.response, JsDate(0));
    let path = Some("/api".to_owned());
    let strict = CookieOptions { http_only: true, same_site: Some(SameSite::Strict), ..CookieOptions::default() };
    let none = CookieOptions { secure: true, same_site: Some(SameSite::None), path, ..CookieOptions::default() };
    response.set_cookie("plain", "a b;c,d\"é", &CookieOptions::default(), now)?;
    response.set_cookie("strict", "1", &strict, now)?;
    response.set_cookie("none", "", &none, now)?;
    let now = JsDate(1_700_000_000_123);
    let same_site = Some(SameSite::Lax);
    let max_age_ms = Some(600_000.0);
    let timed = CookieOptions { max_age_ms, http_only: true, secure: true, same_site, path: None };
    response.set_cookie("timed", "x", &timed, now)?;
    response.set_cookie("short", "x", &CookieOptions { max_age_ms: Some(1500.7), ..CookieOptions::default() }, now)?;
    response.clear_cookie("gone");
    Ok(())
}

fn keep_cookie(request: &Request) -> Result<()> {
    request.response.set_cookie("kept", "1", &CookieOptions::default(), JsDate(0))
}

fn events(events: Vec<Result<ServerEvent>>) -> Reply {
    Reply::Events(stream::iter(events).boxed())
}

fn late() -> Error {
    Error::bad_request("late")
}

fn redirect_target(request: &Request) -> String {
    request.query.get("to").and_then(JsValue::as_str).unwrap_or("undefined").to_owned()
}

struct Routes(Vec<Route<()>>);

impl Routes {
    fn add(&mut self, route: Route<()>) {
        self.0.push(route);
    }

    fn sync(
        &mut self,
        method: Method,
        path: &str,
        handler: impl Fn(Request) -> Result<Reply> + Send + Sync + 'static,
    ) -> &mut Route<()> {
        let handler = move |request| std::future::ready(handler(request));
        self.add(Route::new(method, &format!("/api/wire/{path}"), "WireController.handler", (), handler));
        self.0.last_mut().expect("a route was just added")
    }

    fn get(&mut self, path: &str, handler: impl Fn(Request) -> Result<Reply> + Send + Sync + 'static) {
        self.sync(Method::GET, path, handler);
    }

    fn get_with(
        &mut self,
        path: &str,
        (name, value): (HeaderName, &'static str),
        handler: impl Fn(Request) -> Result<Reply> + Send + Sync + 'static,
    ) {
        self.sync(Method::GET, path, handler).headers.push((name, HeaderValue::from_static(value)));
    }
}

fn add_answers(routes: &mut Routes) {
    for (name, error) in exceptions() {
        routes.get(&format!("throw/{name}"), move |_| Err(error.clone()));
    }
    for (name, value) in returns() {
        let posted = value.clone();
        routes.get(&format!("return/{name}"), move |_| Ok(value.clone().into()));
        routes.sync(Method::POST, &format!("return/{name}"), move |_| Ok(posted.clone().into()));
    }
    routes.sync(Method::DELETE, "no-content", |_| Ok(Reply::EMPTY)).status = 204;
    routes.sync(Method::DELETE, "no-content-value", |_| Ok(ok().into())).status = 204;
    routes.sync(Method::POST, "accepted", |_| Ok(ok().into())).status = 202;
}

fn add_echoes(routes: &mut Routes) {
    let reply = |request: Request| Ok(echo(&request).into());
    routes.get("echo", reply);
    routes.sync(Method::POST, "echo", reply).status = 200;
    routes.sync(Method::POST, "echo-body", |request| Ok(request.body.into())).status = 200;
    routes.get("echo/:first/and/:second", reply);
    routes.sync(Method::PUT, "echo/:first", reply);
    routes.sync(Method::PATCH, "echo/:other", reply);
    routes.get("echo/literal", |_| Ok("shadowed only for other methods".into()));
    routes.get("uuid/:id", |request| {
        let id = request.params.get("id").and_then(JsValue::as_str).unwrap_or_default();
        Ok(parse_uuid(id)?.into())
    });
    routes.get("cookies", |request| {
        let header = request.header(&COOKIE).map_or(JsValue::Null, JsValue::from);
        let cookie = |name| JsValue::from(request.cookie(name));
        let cookies = JsObject::new().with("header", header);
        Ok(cookies.with("a", cookie("a")).with("c", cookie("c")).with("e", cookie("e")).into())
    });
    routes.get("ip", |request| {
        let ip = request.remote_address.to_string();
        Ok(JsObject::new().with("ip", ip).with("client", request.client_ip()).into())
    });
}

fn add_headers(routes: &mut Routes) {
    let any_origin = (ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    routes.get_with("static", any_origin.clone(), |_| Ok(ok().into()));
    routes.get_with("static-failure", any_origin, |_| Err(late()));
    routes.get_with("typed", (CONTENT_TYPE, "text/plain"), |_| Ok("plain".into()));
    let csv = (CONTENT_TYPE, "text/csv");
    routes.get_with("typed-object", (CONTENT_TYPE, "text/csv; header=present"), |_| {
        Ok(JsObject::new().with("a", 1).into())
    });
    routes.get_with("typed-failure", csv.clone(), |_| Err(late()));
    routes.get_with("typed-failure-object", csv, |_| {
        let body = JsObject::new().with("reason", "x");
        Err(Error::http_with_body("BadRequestException", 400, "", body))
    });
    routes.get("status", |request| {
        request.response.set_status(203);
        Ok(ok().into())
    });
    routes.get("set-cookies", |request| {
        set_cookies(&request)?;
        Ok(ok().into())
    });
    routes.get("cookies-then-throw", |request| {
        let same_site = Some(SameSite::Lax);
        let options = CookieOptions { http_only: true, secure: true, same_site, ..CookieOptions::default() };
        request.response.set_cookie("kept", "1", &options, JsDate(0))?;
        request.response.set_header(KEPT, "yes")?;
        Err(Error::unauthorized_with("no"))
    });
    routes.get("cookies-then-redirect", |request| {
        keep_cookie(&request)?;
        Ok(Reply::redirect("/dashboard"))
    });
    routes.get("redirect", |request| Ok(Reply::redirect(redirect_target(&request))));
    routes.get("redirect-permanently", |request| Ok(Reply::Redirect { status: 301, url: redirect_target(&request) }));
    routes.get("conditional", |request| {
        request.response.set_header(LAST_MODIFIED, "Tue, 14 Nov 2023 22:13:20 GMT")?;
        Ok(ok().into())
    });
    routes.get("own-tag", |request| {
        request.response.set_header(ETAG, "\"mine\"")?;
        Ok(ok().into())
    });
}

fn add_bodies(routes: &mut Routes, directory: &Path) {
    const BYTES: [u8; 4] = [0, 1, 2, 255];
    routes.get("buffer", |_| Ok(Reply::Bytes(BYTES.to_vec().into())));
    routes.get("typed-buffer", |request| {
        request.response.set_header(CONTENT_TYPE, "image/png")?;
        Ok(Reply::Bytes(BYTES.to_vec().into()))
    });
    routes.get("large", |_| Ok(JsObject::new().with("text", "é".repeat(200_000)).into()));
    routes.add(Route::new(Method::GET, "/api/wire/slow", "WireController.slow", (), |_| async {
        tokio::time::sleep(Duration::from_millis(60)).await;
        Ok("slow".into())
    }));
    let files = [
        ("log", directory.join("log.jsonl"), "run 1.jsonl"),
        ("empty", directory.join("empty.jsonl"), "empty.jsonl"),
        ("unicode", directory.join("log.jsonl"), "dir/é \"x\" €😀%41\\.jsonl"),
        ("missing", "/nonexistent-wire-fixture/log.jsonl".into(), "x.jsonl"),
        ("directory", directory.to_owned(), "x.jsonl"),
    ];
    for (name, path, filename) in files {
        let (filename, content_type) = (filename.to_owned(), "application/jsonl".to_owned());
        let download = FileDownload { path, filename, content_type };
        routes.get(&format!("download/{name}"), move |_| Ok(Reply::File(download.clone())));
    }
}

fn add_streams(routes: &mut Routes) {
    routes.get("sse", |_| {
        let events = stream::iter(0..3).then(|i| async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            Ok(ServerEvent::new(JsObject::new().with("i", i)))
        });
        Ok(Reply::Events(events.boxed()))
    });
    routes.get("sse-fields", |_| {
        let kind = Some("kind\n".to_owned());
        let full =
            ServerEvent { kind, id: Some("x\ry".into()), retry: Some(1500.0), ..ServerEvent::new("a\nb\r\nc\rd") };
        let nameless = ServerEvent { kind: Some(String::new()), ..ServerEvent::new("") };
        let list = JsValue::Array(vec![1.into(), JsObject::new().with("a", "é").into()].into());
        let rest = [JsValue::Null, list].map(ServerEvent::new);
        Ok(events([full, nameless].into_iter().chain(rest).map(Ok).collect()))
    });
    routes.get("sse-empty", |_| Ok(events(vec![])));
    routes.get("sse-silent", |_| Ok(Reply::Events(stream::pending().boxed())));
    routes.get("sse-fails", |_| Ok(events(vec![Err(late())])));
    routes.get("sse-throws", |_| Err(Error::forbidden("early")));
    routes.get("sse-fails-later", |_| {
        let first = stream::once(async {
            tokio::time::sleep(Duration::from_millis(30)).await;
            Ok(ServerEvent::new("one"))
        });
        Ok(Reply::Events(first.chain(stream::iter([Err(late())])).boxed()))
    });
    routes.get("sse-cookie", |request| {
        keep_cookie(&request)?;
        Ok(events(vec![Ok(ServerEvent::new("x"))]))
    });
}

#[derive(Clone)]
struct Trail(String);

fn leave_trail(request: &mut Request, step: &str) -> Result<()> {
    let trail = request.extensions.remove::<Trail>().map_or_else(String::new, |trail| trail.0) + step + ";";
    request.response.set_header(TRAIL, &trail)?;
    request.extensions.insert(Trail(trail));
    Ok(())
}

fn rejects(request: &Request, step: &str) -> bool {
    request.query.get("reject").and_then(JsValue::as_str) == Some(step)
}

struct Order;

#[async_trait]
impl Pipeline<()> for Order {
    async fn guard(&self, _: &Route<()>, request: &mut Request) -> Result<()> {
        if !request.path.starts_with("/api/order") {
            return Ok(());
        }
        leave_trail(request, "guard")?;
        if rejects(request, "guard") { Err(Error::unauthorized_with("guard")) } else { Ok(()) }
    }

    async fn intercept(&self, route: &Route<()>, mut request: Request, next: Next<'_, ()>) -> Result<Reply> {
        if !request.path.starts_with("/api/order") {
            return next.run(request).await;
        }
        let is_static = route.headers.iter().any(|(name, _)| *name == STATIC);
        leave_trail(&mut request, &format!("interceptor {} {}", route.status, if is_static { "yes" } else { "no" }))?;
        if rejects(&request, "interceptor") {
            return Err(Error::forbidden("interceptor"));
        }
        let trail = request.extensions.get::<Trail>().map_or_else(String::new, |trail| trail.0.clone());
        let response = request.response.clone();
        let reply = next.run(request).await?;
        response.set_header(TRAIL, &format!("{trail}after;"))?;
        Ok(reply)
    }
}

pub fn api(directory: &Path) -> App<()> {
    let mut routes = Routes(Vec::new());
    add_answers(&mut routes);
    add_echoes(&mut routes);
    add_headers(&mut routes);
    add_bodies(&mut routes, directory);
    add_streams(&mut routes);
    let order = |request: Request| async move {
        let step = request.params.get("step").and_then(JsValue::as_str).unwrap_or_default();
        if matches!(step, "pipe" | "handler") {
            return Err(Error::bad_request(step));
        }
        let trail = request.extensions.get::<Trail>().map_or(JsValue::Undefined, |trail| trail.0.as_str().into());
        Ok(JsObject::new().with("step", step).with("trail", trail).into())
    };
    routes.add(Route::new(Method::GET, "/api/order/:step", "OrderController.order", (), order).header(STATIC, "yes"));
    App::new(routes.0, Order).prefix("/api").keep_raw_body().asset(
        "/api/spec.json",
        "application/json; charset=utf-8",
        r#"{"openapi":"3.0.0"}"#,
    )
}

pub fn worker() -> App<()> {
    App::new(Vec::new(), Unguarded)
}
