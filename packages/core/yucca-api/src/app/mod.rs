//! The roles as whole applications: their components, routes and start-up, in the order Nest has them.

pub mod admin;
pub mod api;
mod boot;
mod controller;
mod pipeline;
pub mod worker;

use std::sync::Arc;

use async_trait::async_trait;
use component::{Ctx, Result};
use http_server::server::{App, Request};
use telemetry::{NestLogger, OtelEnv, WideContextRepository};

pub use boot::{Machine, run};
pub(crate) use boot::{otel_env, print_error, write_document};
pub use controller::{
    Access, Authentication, Controller, Endpoint, MappedController, MappedRoute, map, take_operations,
};
pub use pipeline::RolePipeline;

use crate::utils::openapi::OpenApiOptions;

pub const PREFIX: &str = "/api";

/// The components of a role that live as long as its process. Those of one request are made from them by [`Scope`].
#[async_trait]
pub trait Providers: Clone + Send + Sync + 'static {
    /// The module and what it imports besides telemetry, as Nest names them while it starts.
    const MODULE: &'static str;
    const IMPORTS: &'static [&'static str];
    const OPENAPI: OpenApiOptions;

    fn new(ctx: &Ctx) -> Result<Self>;

    async fn on_module_init(&self) -> Result<()>;

    async fn on_application_bootstrap(&self) -> Result<()>;

    /// The controllers in the order of the module: of two routes that match, the first one answers.
    fn controllers() -> Vec<MappedController<Self>>;

    async fn authorize(scope: &Scope<Self>, access: &Access, request: &mut Request) -> Result<()>;
}

#[derive(Clone)]
pub struct Scope<P> {
    pub ctx: Ctx,
    pub providers: P,
    pub wide_context: WideContextRepository,
}

pub fn application<P: Providers>(
    ctx: Ctx,
    otel: OtelEnv,
    console: Arc<NestLogger>,
    providers: P,
    controllers: Vec<MappedController<P>>,
) -> App<Access> {
    let routes = controllers.into_iter().flat_map(|controller| controller.into_routes(&ctx, &providers)).collect();
    App::new(routes, RolePipeline::new(ctx, otel, console, providers)).prefix(PREFIX)
}
