use std::borrow::Cow;
use std::sync::Arc;

use async_trait::async_trait;
use component::{BoxFuture, Error, Result};
use http::{HeaderMap, HeaderName, HeaderValue, Method};

use super::reply::Reply;
use super::request::Request;
use super::router::PathPattern;

type Handler = Arc<dyn Fn(Request) -> BoxFuture<'static, Result<Reply>> + Send + Sync>;

/// A controller method. `T` is what the guards and interceptors of the role need to know about it.
pub struct Route<T> {
    pub method: Method,
    pub pattern: PathPattern,
    /// `Controller.method`, as logs and metrics name it.
    pub label: Cow<'static, str>,
    pub status: u16,
    pub headers: Vec<(HeaderName, HeaderValue)>,
    pub data: T,
    handler: Handler,
}

impl<T> Route<T> {
    /// `pattern` is the full Express pattern, such as `/api/connections/:id`. Panics when it is not valid.
    pub fn new<F, R>(method: Method, pattern: &str, label: impl Into<Cow<'static, str>>, data: T, handler: F) -> Self
    where
        F: Fn(Request) -> R + Send + Sync + 'static,
        R: Future<Output = Result<Reply>> + Send + 'static,
    {
        Self {
            status: if method == Method::POST { 201 } else { 200 },
            pattern: PathPattern::new(pattern),
            handler: Arc::new(move |request| Box::pin(handler(request))),
            headers: Vec::new(),
            method,
            label: label.into(),
            data,
        }
    }

    pub fn status(mut self, status: u16) -> Self {
        self.status = status;
        self
    }

    /// `@Header(name, value)`: also present on failures of anything after the guards.
    pub fn header(mut self, name: HeaderName, value: &'static str) -> Self {
        self.headers.push((name, HeaderValue::from_static(value)));
        self
    }
}

pub struct Next<'a, T>(pub(super) &'a Route<T>);

impl<T> Next<'_, T> {
    pub fn run(self, request: Request) -> BoxFuture<'static, Result<Reply>> {
        (self.0.handler)(request)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Body,
    Routing,
    Guard,
    /// Interceptors, pipes, the handler and the sending of its answer.
    Handler,
}

pub struct Failure<'a, T> {
    pub stage: Stage,
    pub error: &'a Error,
    pub method: &'a Method,
    pub target: &'a str,
    pub path: &'a str,
    pub headers: &'a HeaderMap,
    pub route: Option<&'a Route<T>>,
    /// The error is sent as JSON although the handler has announced another type.
    pub is_mislabelled: bool,
}

/// The guards, interceptors and exception filter all routes of a role share.
#[async_trait]
pub trait Pipeline<T: Send + Sync + 'static>: Send + Sync + 'static {
    /// Wraps everything between the body parsers and the response, for example in a task-local scope.
    fn scope(&self, request: BoxFuture<'static, ()>) -> BoxFuture<'static, ()> {
        request
    }

    async fn guard(&self, _route: &Route<T>, _request: &mut Request) -> Result<()> {
        Ok(())
    }

    async fn intercept(&self, _route: &Route<T>, request: Request, next: Next<'_, T>) -> Result<Reply> {
        next.run(request).await
    }

    fn failed(&self, _failure: &Failure<'_, T>) {}
}

pub struct Unguarded;

impl<T: Send + Sync + 'static> Pipeline<T> for Unguarded {}
