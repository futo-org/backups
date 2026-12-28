use std::borrow::Cow;
use std::sync::Arc;

use component::{EnvSource, Error, Fields, Level, LogSink};
use js_compat::{JsObject, JsValue};

use crate::env::raw;
use crate::errors::{
    assigned_properties, constructor_name, error_name, http_options, is_aggregate, is_thrown_without_frames, stack,
};
use crate::inspect::Inspect;
use crate::local_time::LocalTime;
use crate::now_millis;
use crate::output::Output;

const DEPTH: usize = 5;
const LEVELS: [(&str, Level); 6] = [
    ("verbose", Level::Trace),
    ("debug", Level::Debug),
    ("log", Level::Info),
    ("warn", Level::Warn),
    ("error", Level::Error),
    ("fatal", Level::Fatal),
];

pub struct NestLogger {
    colors: bool,
    levels: Vec<Level>,
    local_time: LocalTime,
    output: Arc<dyn Output>,
}

impl NestLogger {
    pub fn new(env: &dyn EnvSource, output: Arc<dyn Output>) -> Self {
        let colors = raw(env, "NO_COLOR").is_none_or(|value| value.is_empty());
        let requested = raw(env, "NEST_LOG_LEVEL").unwrap_or_default();
        let levels = enabled_levels(&requested);
        let all = || LEVELS.iter().map(|(_, level)| *level).collect();
        let logger =
            Self { colors, levels: levels.clone().unwrap_or_else(all), local_time: LocalTime::from_env(env), output };
        if levels.is_none() {
            logger.write(Level::Warn, Some("ConsoleLogger"), &format!("Invalid NEST_LOG_LEVEL value \"{requested}\". Expected a log level (\"warn\"), a comma-separated list (\"warn,error\") or a threshold (\">=warn\"). Every log level is enabled instead."));
        }
        logger
    }

    pub fn write(&self, level: Level, context: Option<&str>, message: &str) {
        self.print(level, context, &self.colorize(level, message), &Fields::new());
    }

    pub fn exception(&self, context: Option<&str>, error: &Error) {
        self.print(Level::Error, context, &self.inspect_error(error, 0), &Fields::new());
    }

    fn is_enabled(&self, level: Level) -> bool {
        self.levels.contains(&level) || self.levels.iter().max().is_some_and(|highest| level >= *highest)
    }

    fn print(&self, level: Level, context: Option<&str>, message: &str, params: &Fields) {
        if !self.is_enabled(level) {
            return;
        }
        let process = self.colorize(level, &format!("[Nest] {}  - ", std::process::id()));
        let label = self.colorize(level, &format!("{:>7}", label(level).to_uppercase()));
        let context =
            context.filter(|context| !context.is_empty()).map(|context| self.yellow(&format!("[{context}] ")));
        let params = if params.is_empty() {
            String::new()
        } else {
            format!(" {}", self.inspect(true).format(&JsValue::Object(params.clone())))
        };
        let time = self.local_time.at(now_millis()).map(|time| time.format("%m/%d/%Y, %-I:%M:%S %p").to_string());
        let time = time.unwrap_or_default();
        let line = format!("{process}{time} {label} {}{message}{params}\n", context.unwrap_or_default());
        if level >= Level::Error { self.output.stderr(&line) } else { self.output.stdout(&line) }
    }

    fn inspect(&self, compact: bool) -> Inspect {
        Inspect { colors: self.colors, compact, depth: DEPTH }
    }

    fn inspect_error(&self, error: &Error, indent: usize) -> String {
        let stack = stack(error);
        let inspect = self.inspect(false);
        let mut entries = self.http_properties(error, indent + 2);
        let mut assigned = assigned_properties(error);
        for key in ["name", "message"] {
            if assigned.get(key).and_then(JsValue::as_str).is_some_and(|value| stack.contains(value)) {
                assigned.remove(key);
            }
        }
        entries.extend(inspect.properties(&assigned, 0, indent));
        if let Some(cause) = error.cause().filter(|_| error.http_body().is_none()) {
            entries.push(format!("[cause]: {}", self.inspect_error(cause, indent + 2)));
        }
        if is_aggregate(error) {
            let errors: Vec<_> = error.errors().iter().map(|error| self.inspect_error(error, indent + 4)).collect();
            let errors = if errors.is_empty() { "[]".to_owned() } else { inspect.block(errors, "[", "]", indent + 2) };
            entries.push(format!("[errors]: {errors}"));
        }
        let heading = inspect_heading(error, &stack).replace('\n', &format!("\n{}", " ".repeat(indent)));
        if entries.is_empty() { heading } else { inspect.block(entries, &format!("{heading} {{"), "}", indent) }
    }

    fn http_properties(&self, error: &Error, indent: usize) -> Vec<String> {
        let Some(http) = error.http_body() else { return Vec::new() };
        let inspect = self.inspect(false);
        let cause = |indent: usize| error.cause().map(|cause| self.inspect_error(cause, indent));
        let options = cause(indent + 2).map(|cause| vec![format!("cause: {cause}")]);
        let options = options
            .map_or_else(|| inspect.format(&http_options(error)), |options| inspect.block(options, "{", "}", indent));
        let undefined = || inspect.format(&JsValue::Undefined);
        let response = JsObject::new().with("response", http.body.clone()).with("status", http.status);
        let mut entries = inspect.properties(&response, 0, indent - 2);
        entries.push(format!("options: {options}"));
        entries.push(format!("cause: {}", cause(indent).unwrap_or_else(undefined)));
        entries.push(format!("errorCode: {}", undefined()));
        entries
    }

    fn colorize(&self, level: Level, text: &str) -> String {
        if !self.colors {
            return text.to_owned();
        }
        match level {
            Level::Debug => format!("\x1b[95m{text}\x1b[39m"),
            Level::Warn => format!("\x1b[33m{text}\x1b[39m"),
            Level::Error => format!("\x1b[31m{text}\x1b[39m"),
            Level::Trace => format!("\x1b[96m{text}\x1b[39m"),
            Level::Fatal => format!("\x1b[1m{text}\x1b[0m"),
            Level::Info => format!("\x1b[32m{text}\x1b[39m"),
        }
    }

    fn yellow(&self, text: &str) -> String {
        if self.colors { format!("\x1b[38;5;3m{text}\x1b[39m") } else { text.to_owned() }
    }
}

impl LogSink for NestLogger {
    fn log(&self, level: Level, context: Option<&str>, message: &str, fields: Fields) {
        self.print(level, context, &self.colorize(level, message), &fields);
    }
}

fn inspect_heading<'a>(error: &Error, stack: &'a str) -> Cow<'a, str> {
    let (class, name) = (constructor_name(error), error_name(error));
    let heading: Cow<'a, str> = match stack.strip_prefix(name) {
        Some(rest) if name.ends_with("Error") && class.contains(name) => format!("{class}{rest}").into(),
        Some(rest) if name.ends_with("Error") => format!("{class} [{name}]{rest}").into(),
        _ => stack.into(),
    };
    if is_thrown_without_frames(error) { format!("[{heading}]").into() } else { heading }
}

fn label(level: Level) -> &'static str {
    LEVELS.iter().find(|(_, candidate)| *candidate == level).map_or("log", |(label, _)| label)
}

fn level_named(name: &str) -> Option<Level> {
    LEVELS.iter().find(|(label, _)| *label == name).map(|(_, level)| *level)
}

fn enabled_levels(value: &str) -> Option<Vec<Level>> {
    let value = value.replace(' ', "").to_lowercase();
    if value.is_empty() {
        return Some(LEVELS.iter().map(|(_, level)| *level).collect());
    }
    let from = |included: &dyn Fn(Level) -> bool| {
        LEVELS.iter().map(|(_, level)| *level).filter(|level| included(*level)).collect()
    };
    if let Some(threshold) = value.strip_prefix(">=") {
        let threshold = level_named(threshold)?;
        return Some(from(&|level| level >= threshold));
    }
    if let Some(threshold) = value.strip_prefix('>') {
        let threshold = level_named(threshold)?;
        return Some(from(&|level| level > threshold));
    }
    if let Some(threshold) = level_named(&value) {
        return Some(from(&|level| level >= threshold));
    }
    value.split(',').map(level_named).collect()
}
