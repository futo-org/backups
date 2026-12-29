use std::net::IpAddr;
use std::panic::AssertUnwindSafe;
use std::sync::Arc;

use bytes::Bytes;
use component::Error;
use futures::FutureExt;
use http::header::{ALLOW, CONTENT_LENGTH, CONTENT_SECURITY_POLICY, CONTENT_TYPE, HeaderName, X_CONTENT_TYPE_OPTIONS};
use http::request::Parts;
use http::{Extensions, HeaderValue, Method, StatusCode};
use hyper::body::Incoming;
use js_compat::JsObject;
use js_compat::querystring::parse_query;
use js_compat::uri::encode_url;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use super::body::{BodyError, ParsedBody, discard, parse_body};
use super::head::{Head, HeaderList, ResponseHead};
use super::reply::{Body, Conditions, empty, full, is_mislabelled, send, send_error, send_reply};
use super::request::Request;
use super::route::{Failure, Next, Pipeline, Route, Stage};
use super::router::{PathPattern, UndecodableSegment, below, check_escapes, find};
use super::swagger::{Documentation, StaticFiles};
use super::text::{escape_html, latin1};

enum Content {
    Fixed(&'static str, Bytes),
    Page { plain: Bytes, below: Bytes },
    Absent,
}

struct Asset {
    pattern: PathPattern,
    content: Content,
}

const HTML: &str = "text/html; charset=utf-8";
const JSON: &str = "application/json; charset=utf-8";
const YAML: &str = "text/yaml; charset=utf-8";
const SCRIPT: &str = "application/javascript; charset=utf-8";
const DOCUMENTATION: &str = "/doc";

pub struct App<T> {
    routes: Vec<Route<T>>,
    pipeline: Box<dyn Pipeline<T>>,
    prefix: Option<&'static str>,
    keeps_raw_body: bool,
    assets: Vec<Asset>,
    files: Option<StaticFiles>,
}

pub(super) type Answer = (Head, Body);

pub(super) struct Call {
    conditions: Conditions,
    path: String,
    query: String,
    peer: IpAddr,
    is_persistent: bool,
}

impl Call {
    pub fn new(parts: Parts, peer: IpAddr, is_persistent: bool, closed: CancellationToken) -> Self {
        let target = parts.uri.to_string();
        Self {
            path: parts.uri.path().to_owned(),
            query: latin1(parts.uri.query().unwrap_or_default().as_bytes()).into_owned(),
            conditions: Conditions { method: parts.method, target, headers: Arc::new(parts.headers), closed },
            peer,
            is_persistent,
        }
    }

    fn request(&self, params: JsObject, body: ParsedBody, response: ResponseHead) -> Request {
        Request {
            method: self.conditions.method.clone(),
            target: self.conditions.target.clone(),
            path: self.path.clone(),
            params,
            query: parse_query(&self.query),
            body: body.value,
            raw_body: body.raw,
            headers: self.conditions.headers.clone(),
            remote_address: self.peer,
            response,
            extensions: Extensions::new(),
        }
    }

    fn cannot(&self) -> String {
        format!("Cannot {} {}", self.conditions.method, self.conditions.target)
    }
}

fn new_head() -> Head {
    let mut headers = HeaderList::default();
    headers.set_static(HeaderName::from_static("x-powered-by"), "Express");
    Head { status: StatusCode::OK, headers }
}

fn undecodable(segment: &UndecodableSegment) -> Error {
    Error::bad_request(format!("Failed to decode param '{}'", segment.0))
}

/// What Express itself answers when no route matches.
fn not_found_page(call: &Call) -> Answer {
    let message = format!("Cannot {} {}", call.conditions.method, encode_url(&call.path));
    let page = format!(
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Error</title>\n</head>\n\
         <body>\n<pre>{}</pre>\n</body>\n</html>\n",
        escape_html(&message)
    );
    let mut head = new_head();
    head.status = StatusCode::NOT_FOUND;
    head.headers.set_static(CONTENT_SECURITY_POLICY, "default-src 'none'");
    head.headers.set_static(X_CONTENT_TYPE_OPTIONS, "nosniff");
    head.headers.set_static(CONTENT_TYPE, "text/html; charset=utf-8");
    head.headers.set(CONTENT_LENGTH, HeaderValue::from(page.len()));
    let body = if call.conditions.method == Method::HEAD { empty() } else { full(page.into()) };
    (head, body)
}

/// What Express itself answers to `OPTIONS` when only its own routes match.
fn allowed_methods() -> Answer {
    const ALLOWED: &str = "GET, HEAD";
    let mut head = new_head();
    head.headers.set_static(ALLOW, ALLOWED);
    head.headers.set(CONTENT_LENGTH, HeaderValue::from(ALLOWED.len()));
    head.headers.set_static(CONTENT_TYPE, "text/plain");
    head.headers.set_static(X_CONTENT_TYPE_OPTIONS, "nosniff");
    (head, full(Bytes::from_static(ALLOWED.as_bytes())))
}

impl<T: Send + Sync + 'static> App<T> {
    pub fn new(routes: Vec<Route<T>>, pipeline: impl Pipeline<T>) -> Self {
        Self {
            routes,
            pipeline: Box::new(pipeline),
            prefix: None,
            keeps_raw_body: false,
            assets: Vec::new(),
            files: None,
        }
    }

    /// The global prefix: unknown paths outside it are answered by Express, in HTML.
    pub fn prefix(mut self, prefix: &'static str) -> Self {
        self.prefix = Some(prefix);
        self
    }

    pub fn keep_raw_body(mut self) -> Self {
        self.keeps_raw_body = true;
        self
    }

    /// Answers GET `path` with a fixed body, before the body parsers.
    pub fn asset(self, path: &str, content_type: &'static str, body: impl Into<Bytes>) -> Self {
        self.answer_with(path, Content::Fixed(content_type, body.into()))
    }

    fn answer_with(mut self, path: &str, content: Content) -> Self {
        self.assets.push(Asset { pattern: PathPattern::new(path), content });
        self
    }

    /// `SwaggerModule.setup('doc', app, document, options)` with the options of the applications: the Swagger UI below
    /// `/doc`, and the document at `/api/spec.json` and `/api/spec.yaml`.
    pub fn swagger(mut self, document: JsObject, title: &str) -> Self {
        let Documentation { page, page_below, script, json, yaml } = Documentation::new(document, title);
        let page = || Content::Page { plain: page.clone(), below: page_below.clone() };
        self.files = Some(StaticFiles::default());
        self.asset("/doc/swagger-ui-init.js", SCRIPT, script.clone())
            .asset("/doc/doc/swagger-ui-init.js", SCRIPT, script)
            .answer_with(DOCUMENTATION, page())
            .answer_with("/doc/index.html", page())
            .answer_with("/doc/LICENSE", Content::Absent)
            .asset("/api/spec.json", JSON, json)
            .asset("/api/spec.yaml", YAML, yaml)
    }

    pub fn routes(&self) -> &[Route<T>] {
        &self.routes
    }

    fn send_asset(&self, call: &Call) -> Option<Answer> {
        let found = find(&self.assets, |asset| (&Method::GET, &asset.pattern), &call.conditions.method, &call.path);
        let (asset, _) = found.ok()??;
        let (content_type, content) = match &asset.content {
            Content::Fixed(content_type, body) => (*content_type, body),
            Content::Page { below, .. } if call.conditions.target.ends_with('/') => (HTML, below),
            Content::Page { plain, .. } => (HTML, plain),
            Content::Absent => {
                let error = Error::http_without_message("NotFoundException", 404, "Not Found");
                return Some(self.fail(call, Stage::Body, None, new_head(), &error));
            }
        };
        let mut head = new_head();
        head.headers.set_static(CONTENT_TYPE, content_type);
        let body = send(&call.conditions, &mut head, Some(content.clone()));
        Some((head, body))
    }

    async fn send_file(&self, call: &Call) -> Option<Answer> {
        let files = self.files.as_ref()?;
        let path = below(&call.path, DOCUMENTATION)?;
        let mut head = new_head();
        Some(match files.send(&call.conditions, &mut head, path).await? {
            Ok(body) => (head, body),
            Err(error) => self.fail(call, Stage::Body, None, head, &error),
        })
    }

    fn fail(&self, call: &Call, stage: Stage, route: Option<&Route<T>>, mut head: Head, error: &Error) -> Answer {
        self.pipeline.failed(&Failure {
            stage,
            error,
            method: &call.conditions.method,
            target: &call.conditions.target,
            path: &call.path,
            headers: &call.conditions.headers,
            route,
            is_mislabelled: is_mislabelled(&head.headers, error),
        });
        let body = send_error(&call.conditions, &mut head, error);
        (head, body)
    }

    fn answer_unknown(&self, call: &Call) -> Answer {
        let error = match self.prefix {
            Some(prefix) if below(&call.path, prefix).is_none() => {
                let is_known = call.conditions.method == Method::OPTIONS
                    && self.assets.iter().any(|asset| asset.pattern.matches(&call.path).is_some());
                return if is_known { allowed_methods() } else { not_found_page(call) };
            }
            Some(_) => check_escapes(&call.path).err().map(|segment| undecodable(&segment)),
            None => None,
        };
        let error = error.unwrap_or_else(|| Error::not_found(call.cannot()));
        self.fail(call, Stage::Routing, None, new_head(), &error)
    }

    async fn dispatch(&self, call: &Call, body: ParsedBody) -> Answer {
        let found = find(&self.routes, |route| (&route.method, &route.pattern), &call.conditions.method, &call.path);
        let (route, params) = match found {
            Ok(Some(found)) => found,
            Ok(None) => return self.answer_unknown(call),
            Err(segment) => return self.fail(call, Stage::Routing, None, new_head(), &undecodable(&segment)),
        };
        let response = ResponseHead::new(new_head());
        let mut request = call.request(params, body, response.clone());
        if let Err(error) = self.pipeline.guard(route, &mut request).await {
            return self.fail(call, Stage::Guard, Some(route), response.snapshot(), &error);
        }
        response.prepare(route.status, &route.headers);
        let outcome = self.pipeline.intercept(route, request, Next(route)).await;
        let mut head = response.snapshot();
        let outcome = match outcome {
            Ok(reply) => send_reply(&call.conditions, &mut head, reply).await,
            Err(error) => Err(error),
        };
        match outcome {
            Ok(body) => (head, body),
            Err(error) => self.fail(call, Stage::Handler, Some(route), head, &error),
        }
    }

    /// Runs in a task of its own: a handler finishes even if the client goes away.
    async fn run(self: Arc<Self>, call: Call, body: ParsedBody) -> Option<Answer> {
        let (sender, receiver) = oneshot::channel();
        let app = self.clone();
        let request = Box::pin(async move {
            let answer = AssertUnwindSafe(app.dispatch(&call, body)).catch_unwind().await;
            let answer = answer.unwrap_or_else(|_| {
                app.fail(&call, Stage::Handler, None, new_head(), &Error::plain("The handler panicked"))
            });
            drop(sender.send(answer));
        });
        tokio::spawn(self.pipeline.scope(request));
        receiver.await.ok()
    }

    /// Fails when the body never arrives in full, and answers nothing once the runtime is shutting down.
    pub(super) async fn answer(self: Arc<Self>, call: Call, body: Incoming) -> Result<Option<Answer>, BodyError> {
        let answer = match self.send_asset(&call) {
            Some(answer) => Some(answer),
            None => self.send_file(&call).await,
        };
        if let Some(answer) = answer {
            tokio::spawn(discard(body, call.is_persistent));
            return Ok(Some(answer));
        }
        match parse_body(body, &call.conditions.headers, self.keeps_raw_body, call.is_persistent).await {
            Ok(body) => Ok(self.run(call, body).await),
            Err(BodyError::Rejected(error)) => Ok(Some(self.fail(&call, Stage::Body, None, new_head(), &error))),
            Err(error) => Err(error),
        }
    }
}
