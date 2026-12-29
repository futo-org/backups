use std::sync::Arc;

use component::EnvSource;
use js_compat::{JsValue, stringify};

use crate::otlp::exporter::ExportError;
use crate::{OtelEnv, Output, env};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum DiagLevel {
    None,
    Error,
    Warn,
    Info,
    Debug,
}

#[derive(Clone)]
pub(crate) struct Diag {
    level: DiagLevel,
    output: Arc<dyn Output>,
}

impl Diag {
    pub(crate) fn from_env(env: &OtelEnv, source: &dyn EnvSource, output: Arc<dyn Output>) -> Self {
        let level = if env.debug { DiagLevel::Debug } else { level_from_env(source) };
        Self { level, output }
    }

    pub(crate) fn info(&self, message: &str) {
        if self.level >= DiagLevel::Info {
            self.output.stdout(&format!("{message}\n"));
        }
    }

    pub(crate) fn error(&self, message: &str) {
        if self.level >= DiagLevel::Error {
            self.output.stderr(&format!("{message}\n"));
        }
    }

    pub(crate) fn exception(&self, error: &ExportError) {
        if self.level >= DiagLevel::Error {
            self.error(&stringify(&JsValue::Object(error.report())).unwrap_or_default());
        }
    }
}

fn level_from_env(source: &dyn EnvSource) -> DiagLevel {
    match env::string(source, "OTEL_LOG_LEVEL").map(|level| level.to_uppercase()).as_deref() {
        None | Some("NONE") => DiagLevel::None,
        Some("ERROR") => DiagLevel::Error,
        Some("WARN") => DiagLevel::Warn,
        Some("DEBUG" | "VERBOSE" | "ALL") => DiagLevel::Debug,
        Some(_) => DiagLevel::Info,
    }
}
