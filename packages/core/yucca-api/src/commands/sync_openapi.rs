use std::process::ExitCode;
use std::sync::Arc;

use backups_shared::email::EmailEnv;
use component::{EnvSource, Level, Result};
use telemetry::{NestLogger, StdOutput};

use crate::app::admin::AdminProviders;
use crate::app::api::ApiProviders;
use crate::app::{Machine, Providers, otel_env, write_document};
use crate::env::{ParsedEnv, Role};

const PREVIEW: [&str; 4] = [
    "------------------------------------------------",
    "Application is running in the PREVIEW mode!",
    "Providers/controllers will not be instantiated.",
    "------------------------------------------------",
];

/// The original loads the modules of both roles, which refuse to load without their settings.
fn check_settings(env: &Arc<dyn EnvSource>) -> Result<()> {
    otel_env(&**env)?;
    ParsedEnv::load(Role::Api, env.clone())?;
    ParsedEnv::load(Role::Admin, env.clone())?;
    EmailEnv::from_source(&**env).map(drop)
}

fn write<P: Providers>(console: &NestLogger) -> Result<()> {
    let say = |context: &str, message: &str| console.framework(Level::Info, context, message);
    say("NestFactory", "Starting Nest application...");
    let (database, others) = P::IMPORTS.split_at(1);
    let modules = ["OpenTelemetryModule"].iter().chain(database).chain(&["OpenTelemetryCoreModule"]).chain(others);
    for module in modules.chain(&[P::MODULE]) {
        say("InstanceLoader", &format!("{module} dependencies initialized"));
    }
    for line in PREVIEW {
        console.framework(Level::Warn, "NestApplicationContext", line);
    }
    write_document(&P::OPENAPI, &mut P::controllers()).map(drop)
}

pub fn run(machine: &Machine) -> Result<ExitCode> {
    check_settings(&machine.env)?;
    let console = NestLogger::new(&*machine.env, Arc::new(StdOutput));
    write::<ApiProviders>(&console)?;
    write::<AdminProviders>(&console)?;
    Ok(ExitCode::SUCCESS)
}
