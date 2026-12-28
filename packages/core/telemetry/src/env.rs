use std::fmt;

use component::EnvSource;
use js_compat::{JsObject, JsValue, stringify_pretty, to_number};

const NODE_ENVS: [&str; 4] = ["development", "production", "test", "provision"];
const TRUTHY: [&str; 6] = ["true", "1", "yes", "on", "y", "enabled"];
const FALSY: [&str; 6] = ["false", "0", "no", "off", "n", "disabled"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeEnv {
    Development,
    Production,
    Test,
    Provision,
}

#[derive(Clone, Debug, PartialEq)]
pub struct OtelEnv {
    pub node_env: NodeEnv,
    pub debug: bool,
    pub sample_rate: f64,
    pub metrics_export_interval: f64,
    pub metrics: String,
    pub tracing: String,
    pub logging: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct EnvError {
    pub issues: Vec<JsValue>,
}

impl fmt::Display for EnvError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&stringify_pretty(&JsValue::Array(self.issues.clone())).unwrap_or_default())
    }
}

impl std::error::Error for EnvError {}

impl OtelEnv {
    pub fn parse(source: &dyn EnvSource) -> Result<Self, EnvError> {
        let mut parser = Parser { source, issues: Vec::new() };
        let env = Self {
            node_env: parser.node_env(),
            debug: parser.string_bool("OTEL_DEBUG", false),
            sample_rate: parser.number("OTEL_SAMPLE_RATE", 1.0, Some((0.0, 1.0))),
            metrics_export_interval: parser.number("OTEL_METRICS_EXPORT_INTERVAL", 10_000.0, None),
            metrics: parser.string("OTEL_METRICS", "http://localhost:8428/opentelemetry/v1/metrics"),
            tracing: parser.string("OTEL_TRACING", "http://localhost:10428/insert/opentelemetry/v1/traces"),
            logging: parser.string("OTEL_LOGGING", "http://localhost:9428/insert/opentelemetry/v1/logs"),
        };
        if parser.issues.is_empty() { Ok(env) } else { Err(EnvError { issues: parser.issues }) }
    }

    pub fn is_development(&self) -> bool {
        self.node_env == NodeEnv::Development
    }
}

struct Parser<'a> {
    source: &'a dyn EnvSource,
    issues: Vec<JsValue>,
}

impl Parser<'_> {
    fn issue(&mut self, name: &str, issue: JsObject, message: impl Into<String>) {
        self.issues.push(issue.with("path", vec![name]).with("message", message.into()).into());
    }

    fn node_env(&mut self) -> NodeEnv {
        match raw(self.source, "NODE_ENV").as_deref() {
            None | Some("development") => NodeEnv::Development,
            Some("production") => NodeEnv::Production,
            Some("test") => NodeEnv::Test,
            Some("provision") => NodeEnv::Provision,
            Some(_) => {
                let issue = JsObject::new().with("code", "invalid_value").with("values", NODE_ENVS.to_vec());
                self.issue("NODE_ENV", issue, invalid_option(&NODE_ENVS));
                NodeEnv::Development
            }
        }
    }

    fn string_bool(&mut self, name: &str, default: bool) -> bool {
        let Some(value) = raw(self.source, name) else { return default };
        let value = value.to_lowercase();
        if TRUTHY.contains(&value.as_str()) {
            return true;
        }
        if !FALSY.contains(&value.as_str()) {
            let values = [TRUTHY, FALSY].concat();
            let issue = JsObject::new()
                .with("code", "invalid_value")
                .with("expected", "stringbool")
                .with("values", values.clone());
            self.issue(name, issue, invalid_option(&values));
        }
        false
    }

    fn number(&mut self, name: &str, default: f64, range: Option<(f64, f64)>) -> f64 {
        let Some(value) = raw(self.source, name) else { return default };
        let value = to_number(&value);
        if !value.is_finite() {
            let received = if value.is_nan() { "NaN" } else { "Infinity" };
            let issue =
                JsObject::new().with("expected", "number").with("code", "invalid_type").with("received", received);
            let received = if value.is_nan() { "NaN" } else { "number" };
            self.issue(name, issue, format!("Invalid input: expected number, received {received}"));
            return default;
        }
        match range {
            Some((minimum, _)) if value < minimum => {
                self.out_of_range(name, ("too_small", "minimum", "Too small", ">="), minimum);
            }
            Some((_, maximum)) if value > maximum => {
                self.out_of_range(name, ("too_big", "maximum", "Too big", "<="), maximum);
            }
            _ => {}
        }
        value
    }

    fn out_of_range(&mut self, name: &str, (code, bound, label, operator): (&str, &str, &str, &str), limit: f64) {
        let issue =
            JsObject::new().with("origin", "number").with("code", code).with(bound, limit).with("inclusive", true);
        self.issue(name, issue, format!("{label}: expected number to be {operator}{limit}"));
    }

    fn string(&self, name: &str, default: &str) -> String {
        raw(self.source, name).unwrap_or_else(|| default.to_owned())
    }
}

fn invalid_option(values: &[&str]) -> String {
    let options: Vec<_> = values.iter().map(|value| format!("\"{value}\"")).collect();
    format!("Invalid option: expected one of {}", options.join("|"))
}

pub(crate) fn raw(source: &dyn EnvSource, name: &str) -> Option<String> {
    match source.get(name) {
        JsValue::String(value) => Some(value),
        _ => None,
    }
}

pub(crate) fn string(source: &dyn EnvSource, name: &str) -> Option<String> {
    raw(source, name).filter(|value| !js_compat::trim(value).is_empty())
}

pub(crate) fn number(source: &dyn EnvSource, name: &str) -> Option<f64> {
    string(source, name).map(|value| to_number(&value)).filter(|value| !value.is_nan())
}

pub(crate) fn boolean(source: &dyn EnvSource, name: &str) -> bool {
    string(source, name).is_some_and(|value| js_compat::trim(&value).to_lowercase() == "true")
}

pub(crate) fn list(source: &dyn EnvSource, name: &str) -> Option<Vec<String>> {
    let value = string(source, name)?;
    Some(value.split(',').map(js_compat::trim).filter(|entry| !entry.is_empty()).map(str::to_owned).collect())
}
