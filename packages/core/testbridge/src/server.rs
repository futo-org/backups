use std::sync::Arc;

use async_trait::async_trait;
use component::{BoxFuture, Error, FromJs, Result};
use futures::{StreamExt, stream};
use http_server::server::{App, EventStream, Failure, Next, Pipeline, Reply, Request, Route, Server};
use js_compat::{JsObject, JsValue};
use telemetry::{NestLogger, OtelEnv, StdOutput};
use tokio::sync::mpsc;
use yucca_api::app::admin::AdminProviders;
use yucca_api::app::api::ApiProviders;
use yucca_api::app::{Access, PREFIX, Providers, RolePipeline};

use crate::seams;
use crate::world::{Injector, World};

/// The pipeline of a role on the thread of the realm: the components may be mocks, which only answer there.
struct RealmPipeline<P> {
    role: RolePipeline<P>,
    realm: Injector,
}

#[async_trait]
impl<P: Providers> Pipeline<Access> for RealmPipeline<P> {
    fn scope(&self, request: BoxFuture<'static, ()>) -> BoxFuture<'static, ()> {
        self.realm.spawn(self.role.scope(request));
        Box::pin(std::future::ready(()))
    }

    async fn guard(&self, route: &Route<Access>, request: &mut Request) -> Result<()> {
        self.role.guard(route, request).await
    }

    async fn intercept(&self, route: &Route<Access>, request: Request, next: Next<'_, Access>) -> Result<Reply> {
        Ok(match self.role.intercept(route, request, next).await? {
            Reply::Events(events) => Reply::Events(forward(events)),
            reply => reply,
        })
    }

    fn failed(&self, failure: &Failure<'_, Access>) {
        self.role.failed(failure);
    }
}

/// The connection polls the events of a reply on a thread of the runtime.
fn forward(mut events: EventStream) -> EventStream {
    let (sender, mut receiver) = mpsc::unbounded_channel();
    World::current().spawn(Box::pin(async move {
        loop {
            let event = tokio::select! {
                event = events.next() => event,
                () = sender.closed() => None,
            };
            let Some(event) = event else { return };
            drop(sender.send(event));
        }
    }));
    stream::poll_fn(move |context| receiver.poll_recv(context)).boxed()
}

fn application<P: Providers + FromJs>(providers: JsValue) -> Result<App<Access>> {
    let ctx = seams::ctx();
    let providers = P::from_js(providers)?;
    let otel = OtelEnv::parse(&*ctx.env).map_err(|error| Error::plain(error.to_string()))?;
    let console = Arc::new(NestLogger::new(&*ctx.env, Arc::new(StdOutput)));
    let routes = P::controllers().into_iter().flat_map(|controller| controller.into_routes(&ctx, &providers)).collect();
    let role = RolePipeline::new(ctx.clone(), otel, console, providers);
    Ok(App::new(routes, RealmPipeline { role, realm: World::current().injector() }).prefix(PREFIX))
}

fn describe(route: &Route<Access>) -> JsValue {
    format!("{} {}", route.method, route.pattern.source()).into()
}

/// Serves the routes of a role with the components of a Nest application, and says which routes those are.
pub fn start(role: &str, providers: JsValue, keeps_raw_body: bool) -> Result<(Server, JsObject)> {
    let app = match role {
        "api" => application::<ApiProviders>(providers)?,
        "admin" => application::<AdminProviders>(providers)?,
        _ => return Err(Error::type_error(format!("{role} is not a role that answers requests"))),
    };
    let app = if keeps_raw_body { app.keep_raw_body() } else { app };
    let routes = JsValue::Array(app.routes().iter().map(describe).collect());
    let server = app.listen(0).map_err(|error| Error::plain(error.to_string()))?;
    let port = f64::from(server.local_addr().port());
    Ok((server, JsObject::new().with("port", port).with("routes", routes)))
}
