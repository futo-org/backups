use std::sync::Arc;

use backups_shared::features::FeatureFlagDefinition;
use component::{BoxFuture, Ctx, Result};
use http::{HeaderName, Method};
use http_server::openapi::Operation;
use http_server::server::{Reply, Request, Route};
use telemetry::WideContextRepository;

use super::{PREFIX, Providers, Scope};
use crate::enums::ApiTokenScope;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Authentication {
    #[default]
    None,
    /// `@AuthRoute({ optional: true })`
    Optional,
    /// `@AuthRoute()`
    Required,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Access {
    pub authentication: Authentication,
    pub scope: Option<ApiTokenScope>,
    pub feature: Option<FeatureFlagDefinition>,
    pub internal: bool,
}

/// A controller class. It is made for every request, which costs a few reference counts.
pub trait Controller: Sized + Send + 'static {
    type Providers: Providers;

    /// The name of the class. Logs and metrics call a route `Class.method`.
    const NAME: &'static str;
    const PATH: &'static str;
    /// `@ApiTags`; without it the documentation shows the name of the class.
    const TAG: Option<&'static str> = None;

    fn new(scope: &Scope<Self::Providers>) -> Self;

    /// The routes in the order of the methods in the class.
    fn endpoints() -> Vec<Endpoint<Self>>;
}

type Handler<C> = Arc<dyn Fn(C, Request) -> BoxFuture<'static, Result<Reply>> + Send + Sync>;
type Describe = Box<dyn FnOnce(Operation) -> Operation>;

pub struct Endpoint<C> {
    method: Method,
    path: &'static str,
    name: &'static str,
    handler: Handler<C>,
    access: Access,
    status: u16,
    headers: Vec<(HeaderName, &'static str)>,
    describe: Option<Describe>,
}

macro_rules! methods {
    ($($constructor:ident $method:ident $status:literal;)*) => {$(
        pub fn $constructor<F, R>(path: &'static str, name: &'static str, handler: F) -> Self
        where
            F: Fn(C, Request) -> R + Send + Sync + 'static,
            R: Future<Output = Result<Reply>> + Send + 'static,
        {
            Self {
                method: Method::$method,
                path,
                name,
                handler: Arc::new(move |controller, request| Box::pin(handler(controller, request))),
                access: Access::default(),
                status: $status,
                headers: Vec::new(),
                describe: Some(Box::new(|operation| operation)),
            }
        }
    )*};
}

impl<C> Endpoint<C> {
    methods! {
        get GET 200;
        post POST 201;
        put PUT 200;
        patch PATCH 200;
        delete DELETE 200;
    }

    /// `@AuthRoute()`
    pub fn auth(mut self) -> Self {
        self.access.authentication = Authentication::Required;
        self
    }

    /// `@AuthRoute({ optional: true })`
    pub fn optional_auth(mut self) -> Self {
        self.access.authentication = Authentication::Optional;
        self
    }

    /// `@RequireScope(scope)`
    pub fn scope(mut self, scope: ApiTokenScope) -> Self {
        self.access.scope = Some(scope);
        self
    }

    /// `@RequireFeature(flag)`
    pub fn feature(mut self, feature: FeatureFlagDefinition) -> Self {
        self.access.feature = Some(feature);
        self
    }

    /// `@UseGuards(InternalGuard)`
    pub fn internal(mut self) -> Self {
        self.access.internal = true;
        self
    }

    /// `@HttpCode(status)`
    pub fn status(self, status: u16) -> Self {
        Self { status, ..self }
    }

    /// `@Header(name, value)`
    pub fn header(mut self, name: HeaderName, value: &'static str) -> Self {
        self.headers.push((name, value));
        self
    }

    /// The parameters and responses that swagger reads from the method.
    pub fn document(mut self, describe: impl FnOnce(Operation) -> Operation + 'static) -> Self {
        self.describe = Some(Box::new(describe));
        self
    }

    /// `@ApiExcludeEndpoint()`, or a class with `@ApiExcludeController()`
    pub fn undocumented(self) -> Self {
        Self { describe: None, ..self }
    }
}

type Run<P> = Arc<dyn Fn(&Scope<P>, Request) -> BoxFuture<'static, Result<Reply>> + Send + Sync>;

pub struct MappedRoute<P> {
    pub method: Method,
    pub pattern: String,
    pub operation: Option<Operation>,
    label: String,
    access: Access,
    status: u16,
    headers: Vec<(HeaderName, &'static str)>,
    run: Run<P>,
}

pub struct MappedController<P> {
    pub name: &'static str,
    pub path: String,
    pub routes: Vec<MappedRoute<P>>,
}

fn joined(path: &str) -> &str {
    path.trim_end_matches('/')
}

pub fn map<C: Controller>() -> MappedController<C::Providers> {
    let path = format!("{PREFIX}{}", joined(C::PATH));
    let routes = C::endpoints().into_iter().map(|endpoint| map_route::<C>(&path, endpoint)).collect();
    MappedController { name: C::NAME, path, routes }
}

fn map_route<C: Controller>(controller: &str, endpoint: Endpoint<C>) -> MappedRoute<C::Providers> {
    let Endpoint { method, path, name, handler, access, status, headers, describe } = endpoint;
    let pattern = format!("{controller}{}", joined(path));
    let tag = C::TAG.unwrap_or_else(|| C::NAME.trim_end_matches("Controller"));
    let operation =
        describe.map(|describe| describe(Operation::new(method.clone(), &pattern, name, tag).status(status)));
    MappedRoute {
        method,
        pattern,
        operation,
        label: format!("{}.{name}", C::NAME),
        access,
        status,
        headers,
        run: Arc::new(move |scope, request| handler(C::new(scope), request)),
    }
}

/// What the documentation has to say about the routes, which do not need it to answer.
pub fn take_operations<P>(controllers: &mut [MappedController<P>]) -> Vec<Operation> {
    let routes = controllers.iter_mut().flat_map(|controller| &mut controller.routes);
    routes.filter_map(|route| route.operation.take()).collect()
}

impl<P: Providers> MappedController<P> {
    pub fn into_routes(self, ctx: &Ctx, providers: &P) -> impl Iterator<Item = Route<Access>> {
        self.routes.into_iter().map(|route| route.into_route(ctx.clone(), providers.clone()))
    }
}

impl<P: Providers> MappedRoute<P> {
    fn into_route(self, ctx: Ctx, providers: P) -> Route<Access> {
        let run = self.run;
        let handler = move |request| {
            let wide_context = WideContextRepository::current().unwrap_or_default();
            run(&Scope { ctx: ctx.clone(), providers: providers.clone(), wide_context }, request)
        };
        let route = Route::new(self.method, &self.pattern, self.label, self.access, handler).status(self.status);
        self.headers.into_iter().fold(route, |route, (name, value)| route.header(name, value))
    }
}
