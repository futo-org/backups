use std::convert::Infallible;
use std::future::pending;
use std::io::{self, ErrorKind};
use std::sync::Arc;

use backups_shared::email::EmailEnv;
use component::{CronReporter, Ctx, EnvSource, Error, Level, LogSink, Metrics, Result};
use http_server::server::{App, Unguarded};
use js_compat::{JsObject, number_to_string};
use telemetry::{MetricRegistry, NestLogger, OtelEnv, Output, StartError, StdOutput, Telemetry, inspect_error};

use super::admin::AdminProviders;
use super::api::ApiProviders;
use super::worker::WorkerProviders;
use super::{Access, MappedController, PREFIX, Providers, application, take_operations};
use crate::env::{AdminEnv, ApiEnv, Env, NodeEnv, ParsedEnv, Role, WorkerEnv};
use crate::utils::openapi::OpenApiOptions;

const TELEMETRY_MODULES: [&str; 2] = ["OpenTelemetryModule", "OpenTelemetryCoreModule"];

type MakeCtx = Box<dyn FnOnce(Arc<dyn LogSink>, Arc<dyn Metrics>) -> Ctx + Send>;

/// Where a role runs. `ctx` receives the log and the metrics that the telemetry of the role has started.
pub struct Machine {
    pub env: Arc<dyn EnvSource>,
    pub ctx: MakeCtx,
}

impl Machine {
    /// For a command, which has no telemetry.
    pub fn plain_ctx(self, env: Arc<dyn EnvSource>) -> Ctx {
        let console = Arc::new(NestLogger::new(&*self.env, Arc::new(StdOutput)));
        Ctx { env, ..(self.ctx)(console, Arc::new(MetricRegistry::default())) }
    }
}

enum Failure {
    /// Nest prints what goes wrong while it makes the components, and exits.
    Reported,
    Uncaught(Error),
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Uncaught(error)
    }
}

/// Runs a role until a signal ends the process: like Node, it has no handler for one. Returns when the role cannot
/// start, after it has said why.
pub async fn run(role: Role, machine: Machine) {
    let result = match Boot::start(role, machine) {
        Ok(boot) => match role {
            Role::Api => boot.serve::<ApiProviders>(|ctx| ApiEnv::new(ctx).yucca_api_port(), App::keep_raw_body).await,
            Role::Admin => {
                boot.serve::<AdminProviders>(|ctx| AdminEnv::new(ctx).yucca_admin_api_port(), |app| app).await
            }
            Role::Worker => boot.work().await,
        },
        Err(error) => Err(error.into()),
    };
    if let Err(Failure::Uncaught(error)) = result {
        print_error(&error);
    }
}

pub fn print_error(error: &Error) {
    StdOutput.stderr(&format!("{}\n", inspect_error(error)));
}

struct Boot {
    ctx: Ctx,
    telemetry: Telemetry,
    console: Arc<NestLogger>,
}

pub fn otel_env(env: &dyn EnvSource) -> Result<OtelEnv> {
    OtelEnv::parse(env).map_err(|error| start_error(StartError::Env(error)))
}

fn start_error(error: StartError) -> Error {
    match error {
        StartError::Env(error) => Error::new("ZodError", error.to_string()),
        StartError::Configuration(message) => Error::plain(message),
    }
}

impl Boot {
    fn start(role: Role, machine: Machine) -> Result<Self> {
        let Machine { env, ctx } = machine;
        let telemetry = Telemetry::start(&*env).map_err(start_error)?;
        let settings = ParsedEnv::load(role, env.clone())?;
        EmailEnv::from_source(&*env)?;
        let console = Arc::new(NestLogger::new(&*env, Arc::new(StdOutput)));
        let ctx = Ctx { env: Arc::new(settings), ..ctx(telemetry.logger(), telemetry.metrics()) };
        Ok(Self { ctx, telemetry, console })
    }

    fn say(&self, context: &str, message: &str) {
        self.console.framework(Level::Info, context, message);
    }

    fn create<P>(&self, module: &str, imports: &[&str], new: fn(&Ctx) -> Result<P>) -> Result<P, Failure> {
        self.say("NestFactory", "Starting Nest application...");
        let providers = new(&self.ctx).map_err(|error| {
            self.console.exception(Some("ExceptionHandler"), &error);
            Failure::Reported
        })?;
        for module in TELEMETRY_MODULES.iter().chain(imports).chain([&module]) {
            self.say("InstanceLoader", &format!("{module} dependencies initialized"));
        }
        Ok(providers)
    }

    fn announce<P>(&self, controllers: &[MappedController<P>]) {
        for controller in controllers {
            self.say("RoutesResolver", &format!("{} {{{}}}:", controller.name, controller.path));
            for route in &controller.routes {
                self.say("RouterExplorer", &format!("Mapped {{{}, {}}} route", route.pattern, route.method));
            }
        }
    }

    async fn serve<P: Providers>(
        self,
        port: fn(&Ctx) -> f64,
        configure: fn(App<Access>) -> App<Access>,
    ) -> Result<Infallible, Failure> {
        let providers = self.create(P::MODULE, P::IMPORTS, P::new)?;
        let mut controllers = P::controllers();
        let document = if Env::new(&self.ctx).node_env() == NodeEnv::Development {
            write_document(&P::OPENAPI, &mut controllers)?
        } else {
            describe(&P::OPENAPI, &mut controllers)?
        };
        self.console.write(Level::Warn, Some("LegacyRouteConverter"), &legacy_route());
        self.announce(&controllers);
        providers.on_module_init().await?;
        providers.on_application_bootstrap().await?;

        let otel = self.telemetry.env().clone();
        let app = application(self.ctx.clone(), otel, self.console.clone(), providers, controllers);
        let title = format!("{} Documentation", P::OPENAPI.description);
        let port = port(&self.ctx);
        self.listen(configure(app).swagger(document, &title), port).await
    }

    async fn work(self) -> Result<Infallible, Failure> {
        let worker = self.create(WorkerProviders::MODULE, WorkerProviders::IMPORTS, WorkerProviders::new)?;
        worker.on_module_init().await?;
        let reporter: Arc<dyn CronReporter> = Arc::new(Scheduler { console: self.console.clone() });
        worker.start_cron_jobs(&self.ctx, &reporter)?;
        worker.on_application_bootstrap().await?;
        let port = WorkerEnv::new(&self.ctx).yucca_metrics_worker_port();
        // The middleware of the telemetry module makes Express decode every path, which the prefix does for the others.
        self.listen(App::<()>::new(Vec::new(), Unguarded).prefix(""), port).await
    }

    async fn listen<T: Send + Sync + 'static>(self, app: App<T>, port: f64) -> Result<Infallible, Failure> {
        self.say("NestApplication", "Nest application successfully started");
        app.listen(valid_port(port)?).map_err(|error| {
            let error = listen_error(&error, port);
            self.console.framework(Level::Error, "NestApplication", &format!("Error: {}", error.message()));
            error
        })?;
        pending().await
    }
}

struct Scheduler {
    console: Arc<NestLogger>,
}

impl CronReporter for Scheduler {
    fn failed(&self, error: &Error) {
        self.console.exception(Some("Scheduler"), error);
    }

    fn missed(&self, message: &str) {
        StdOutput.stderr(&format!("{message}\n"));
    }
}

fn describe<P>(options: &OpenApiOptions, controllers: &mut [MappedController<P>]) -> Result<JsObject> {
    options.specification(&take_operations(controllers)).map_err(|error| Error::plain(error.to_string()))
}

pub fn write_document<P>(options: &OpenApiOptions, controllers: &mut [MappedController<P>]) -> Result<JsObject> {
    let document = describe(options, controllers)?;
    let directory = std::env::current_dir().map_err(|error| host::stream_error(&error, "uv_cwd"))?;
    options.write(document.clone(), &directory)?;
    Ok(document)
}

fn legacy_route() -> String {
    format!(
        "Unsupported route path: \"{PREFIX}/*\". In previous versions, the symbols ?, *, and + were used to denote \
         optional or repeating path parameters. The latest version of \"path-to-regexp\" now requires the use of named \
         parameters. For example, instead of using a route like /users/* to capture all routes starting with \
         \"/users\", you should use /users/{{*path}}. The braces keep the wildcard optional, so it covers the same \
         paths as /users/* did, while /users/*path is narrower and requires at least one extra segment. For more \
         details, refer to the migration guide. Attempting to auto-convert to \"{PREFIX}/{{*path}}\"..."
    )
}

fn valid_port(port: f64) -> Result<u16> {
    if port.fract() == 0.0 && (0.0..65536.0).contains(&port) {
        return Ok(port as u16);
    }
    let port = number_to_string(port);
    let message = format!("options.port should be >= 0 and < 65536. Received type number ({port}).");
    Err(Error::new("RangeError", message).with_code("ERR_SOCKET_BAD_PORT").with_field("code", "ERR_SOCKET_BAD_PORT"))
}

fn listen_error(error: &io::Error, port: f64) -> Error {
    let (reason, address) = match error.kind() {
        ErrorKind::AddrInUse => (": address already in use", "::"),
        ErrorKind::PermissionDenied => (": permission denied", "0.0.0.0"),
        _ => ("", "0.0.0.0"),
    };
    let system = host::stream_error(error, "listen");
    let message = format!("{}{reason} {address}:{port}", system.message());
    let field = |name| system.fields().get(name).cloned().unwrap_or_default();
    Error::plain(message)
        .with_code(system.code().unwrap_or_default())
        .with_field("code", field("code"))
        .with_field("errno", field("errno"))
        .with_field("syscall", "listen")
        .with_field("address", address)
        .with_field("port", port)
}
