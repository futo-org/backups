use std::sync::Arc;

use async_trait::async_trait;
use component::{BoxFuture, Ctx, Error, Level, Result};
use futures::StreamExt;
use http::{HeaderMap, HeaderName, Method};
use http_server::server::{
    EventStream, FOREIGN_HTTP_ERROR, Failure, Next, Pipeline, Reply, Request, Route, Stage, joined_header,
};
use telemetry::{
    InterceptedRequest, LoggingExceptionFilter, LoggingInterceptor, NestLogger, OtelEnv, WideContextRepository,
    WideRequest,
};

use super::{Access, Providers, Scope};

const REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");
const SDK_VERSION: HeaderName = HeaderName::from_static("x-sdk-version");
const HOST_APP: HeaderName = HeaderName::from_static("x-host-app");
const HOST_VERSION: HeaderName = HeaderName::from_static("x-host-version");
const MISLABELLED: &str =
    "Content-Type doesn't match Reply body, you might need a custom ExceptionFilter for non-JSON responses";

pub struct RolePipeline<P> {
    ctx: Ctx,
    otel: OtelEnv,
    console: Arc<NestLogger>,
    providers: P,
}

impl<P> RolePipeline<P> {
    pub fn new(ctx: Ctx, otel: OtelEnv, console: Arc<NestLogger>, providers: P) -> Self {
        Self { ctx, otel, console, providers }
    }
}

fn wide_context() -> WideContextRepository {
    WideContextRepository::current().unwrap_or_default()
}

struct ClientHeaders<'a>(&'a HeaderMap);

impl ClientHeaders<'_> {
    fn describe<T>(&self, method: &Method, path: &str, work: impl FnOnce(&WideRequest<'_>) -> T) -> T {
        let [request_id, sdk_version, host_app, host_version] =
            [REQUEST_ID, SDK_VERSION, HOST_APP, HOST_VERSION].map(|name| joined_header(self.0, &name));
        work(&WideRequest {
            method: method.as_str(),
            path,
            request_id: request_id.as_deref(),
            sdk_version: sdk_version.as_deref(),
            host_app: host_app.as_deref(),
            host_version: host_version.as_deref(),
        })
    }
}

/// Every event is one emission for the interceptor.
fn log_events(events: EventStream, intercepted: InterceptedRequest, status: u16) -> EventStream {
    let mut intercepted = Some(intercepted);
    let log = move |event: &Result<_>| match event {
        Ok(_) => {
            if let Some(intercepted) = &mut intercepted {
                intercepted.next(status);
            }
        }
        Err(error) => {
            if let Some(intercepted) = intercepted.take() {
                intercepted.error(error);
            }
        }
    };
    events.inspect(log).boxed()
}

fn log_reply(result: Result<Reply>, intercepted: InterceptedRequest, status: u16) -> Result<Reply> {
    match result {
        Ok(Reply::Events(events)) => Ok(Reply::Events(log_events(events, intercepted, status))),
        Ok(reply) => {
            intercepted.complete(if let Reply::Redirect { status, .. } = &reply { *status } else { status });
            Ok(reply)
        }
        Err(error) => {
            intercepted.error(&error);
            Err(error)
        }
    }
}

#[async_trait]
impl<P: Providers> Pipeline<Access> for RolePipeline<P> {
    fn scope(&self, request: BoxFuture<'static, ()>) -> BoxFuture<'static, ()> {
        Box::pin(async move { WideContextRepository::new().scope(request).await })
    }

    async fn guard(&self, route: &Route<Access>, request: &mut Request) -> Result<()> {
        let scope = Scope { ctx: self.ctx.clone(), providers: self.providers.clone(), wide_context: wide_context() };
        P::authorize(&scope, &route.data, request).await
    }

    async fn intercept(&self, route: &Route<Access>, request: Request, next: Next<'_, Access>) -> Result<Reply> {
        let interceptor = LoggingInterceptor::new(self.ctx.clone(), wide_context(), &self.otel);
        let intercepted = ClientHeaders(&request.headers)
            .describe(&request.method, &request.path, |request| interceptor.intercept(request, &route.label));
        let response = request.response.clone();
        let result = next.run(request).await;
        log_reply(result, intercepted, response.status())
    }

    fn failed(&self, failure: &Failure<'_, Access>) {
        if failure.stage == Stage::Guard {
            let filter = LoggingExceptionFilter::new(self.ctx.clone(), wide_context());
            let route = failure.route.map(|route| route.pattern.source());
            ClientHeaders(failure.headers).describe(failure.method, failure.path, |request| {
                filter.log_rejection(failure.error, request, route);
            });
        }
        report(&self.console, failure);
    }
}

/// A role without routes still says what it could not read.
pub struct NoRoutes {
    pub console: Arc<NestLogger>,
}

impl Pipeline<()> for NoRoutes {
    fn failed(&self, failure: &Failure<'_, ()>) {
        report(&self.console, failure);
    }
}

fn report<T>(console: &NestLogger, failure: &Failure<'_, T>) {
    if failure.is_mislabelled {
        console.write(Level::Warn, Some("ExpressAdapter"), MISLABELLED);
    }
    if is_unexpected(failure.error) {
        console.exception(Some("ExceptionsHandler"), &failure.error.clone().without_http());
    }
}

/// `BaseExceptionFilter` prints everything that is not an exception of Nest.
fn is_unexpected(error: &Error) -> bool {
    error.http_body().is_none() || error.is_instance_of(FOREIGN_HTTP_ERROR)
}
