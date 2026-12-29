use component::EnvSource;
use js_compat::{JsObject, JsValue, deeper, json_parse, number_to_string, stringify_pretty};

use crate::env::{raw, string};
use crate::local_time::LocalTime;

const INDENT: &str = "    ";
const LINE_SEPARATORS: [char; 2] = ['\u{2028}', '\u{2029}'];
const IGNORED_KEYS: [&str; 8] = ["pid", "hostname", "name", "level", "time", "timestamp", "caller", "msg"];

pub(crate) struct Pretty {
    colors: bool,
    local_time: LocalTime,
}

impl Pretty {
    pub(crate) fn from_env(env: &dyn EnvSource) -> Self {
        Self { colors: is_color_supported(env), local_time: LocalTime::from_env(env) }
    }

    pub(crate) fn line(&self, json: &str) -> String {
        match json_parse(json) {
            Ok(JsValue::Object(mut log)) => {
                log.remove("hostname");
                self.render(&log)
            }
            _ => json.to_owned(),
        }
    }

    fn render(&self, log: &JsObject) -> String {
        let time =
            log.get("time").filter(|time| !time.is_nullish()).map(|time| format!("[{}] ", self.format_time(time)));
        let mut line = time.unwrap_or_default();
        line.push_str(&self.level(log.get("level").unwrap_or(&JsValue::Null)));
        if let Some(metadata) = metadata(log) {
            line.push(' ');
            line.push_str(&metadata);
        }
        line.push(':');
        if let Some(message) = log.get("msg").and_then(scalar_to_string) {
            line.push(' ');
            line.push_str(&self.paint(CYAN, &message));
        }
        line.push('\n');
        match (log.get("type"), log.get("stack")) {
            (Some(JsValue::String(kind)), Some(JsValue::String(stack))) if kind == "Error" => {
                line.push_str(&format!("{INDENT}{}\n", indent_lines(stack)));
            }
            _ => self.write_fields(&mut line, log),
        }
        line
    }

    fn write_fields(&self, line: &mut String, log: &JsObject) {
        let is_error = |key: &str| key == "err" || key == "error";
        let printed = |key: &str, value: &JsValue| {
            !value.is_undefined()
                && (!IGNORED_KEYS.contains(&key) || (key == "msg" && scalar_to_string(value).is_none()))
        };
        for (key, value) in log.iter().filter(|(key, value)| printed(key, value) && !is_error(key)) {
            let lines = pretty_json(value).replace("\\\\", "\\");
            line.push_str(&format!("{INDENT}{}: {}\n", self.paint(MAGENTA, key), indent_lines(&lines)));
        }
        for (key, value) in log.iter().filter(|(key, value)| printed(key, value) && is_error(key)) {
            line.push_str(&render_error(key, &pretty_json(value)));
        }
    }

    fn format_time(&self, time: &JsValue) -> String {
        let JsValue::Number(millis) = time else { return to_display(time) };
        let local = self.local_time.at(*millis as i64);
        local.map_or_else(|| number_to_string(*millis), |local| local.format("%H:%M:%S%.3f").to_string())
    }

    fn level(&self, level: &JsValue) -> String {
        let number = match level {
            JsValue::Number(number) => *number,
            JsValue::String(name) => match name.to_lowercase().as_str() {
                "trace" => 10.0,
                "debug" => 20.0,
                "info" => 30.0,
                "warn" => 40.0,
                "error" => 50.0,
                "fatal" => 60.0,
                other => js_compat::to_number(other),
            },
            _ => f64::NAN,
        };
        let (color, label) = match number {
            10.0 => (GRAY, "TRACE"),
            20.0 => (BLUE, "DEBUG"),
            30.0 => (GREEN, "INFO"),
            40.0 => (YELLOW, "WARN"),
            50.0 => (RED, "ERROR"),
            60.0 => (BACKGROUND_RED, "FATAL"),
            _ => (WHITE, "USERLVL"),
        };
        self.paint(color, label)
    }

    fn paint(&self, color: Color, text: &str) -> String {
        if self.colors { color.paint(text) } else { text.to_owned() }
    }
}

fn metadata(log: &JsObject) -> Option<String> {
    let value = |key: &str| log.get(key).filter(|value| is_truthy(value)).map(to_display);
    let identity = match (value("name"), value("pid")) {
        (Some(name), Some(pid)) => Some(format!("({name}/{pid})")),
        (Some(only), None) | (None, Some(only)) => Some(format!("({only})")),
        (None, None) => None,
    };
    match (identity, value("caller")) {
        (Some(identity), Some(caller)) => Some(format!("{identity} <{caller}>")),
        (identity, caller) => identity.or(caller.map(|caller| format!("<{caller}>"))),
    }
}

fn is_truthy(value: &JsValue) -> bool {
    match value {
        JsValue::Undefined | JsValue::Null => false,
        JsValue::Bool(value) => *value,
        JsValue::Number(value) => *value != 0.0 && !value.is_nan(),
        JsValue::String(value) => !value.is_empty(),
        _ => true,
    }
}

fn scalar_to_string(value: &JsValue) -> Option<String> {
    match value {
        JsValue::String(value) => Some(value.clone()),
        JsValue::Number(value) if value.is_finite() => Some(number_to_string(*value)),
        JsValue::Bool(value) => Some(value.to_string()),
        _ => None,
    }
}

fn to_display(value: &JsValue) -> String {
    match value {
        JsValue::Object(_) => "[object Object]".to_owned(),
        JsValue::Array(values) => {
            let parts: Vec<_> = values
                .iter()
                .map(|value| if value.is_nullish() { String::new() } else { deeper(|| to_display(value)) })
                .collect();
            parts.join(",")
        }
        JsValue::Date(date) => date.to_iso_string(),
        other => scalar_to_string(other).unwrap_or_else(|| "null".to_owned()),
    }
}

fn indent_lines(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\n', "\n    ")
}

fn render_error(key: &str, lines: &str) -> String {
    let text = format!("{INDENT}{key}: {}\n", indent_lines(lines));
    let rendered: Vec<_> = text.split('\n').map(expand_stack).collect();
    rendered.join("\n")
}

fn expand_stack(line: &str) -> String {
    let body = line.trim_start();
    let stack = body.strip_prefix("\"stack\":").map(str::trim_start).filter(|stack| !stack.contains(LINE_SEPARATORS));
    let Some(stack) = stack.map(|stack| stack.strip_suffix(',').unwrap_or(stack)) else { return line.to_owned() };
    let Ok(stack) = serde_json::from_str::<String>(stack) else { return line.to_owned() };
    let indent = &line[..line.len() - body.len()];
    let separator = format!("\n{indent}{INDENT}");
    format!("{indent}\"stack\":{separator}{}", stack.replace('\n', &separator))
}

fn pretty_json(value: &JsValue) -> String {
    stringify_pretty(value).unwrap_or_default()
}

fn is_color_supported(env: &dyn EnvSource) -> bool {
    use std::io::IsTerminal;
    let has = |name: &str| raw(env, name).is_some();
    let argument = |name: &str| std::env::args_os().any(|argument| argument == name);
    let term = string(env, "TERM");
    if has("NO_COLOR") || argument("--no-color") {
        return false;
    }
    has("FORCE_COLOR")
        || argument("--color")
        || (cfg!(windows) && term.as_deref() != Some("dumb"))
        || (std::io::stdout().is_terminal() && term.is_some_and(|term| term != "dumb"))
        || (has("CI") && (has("GITHUB_ACTIONS") || has("GITLAB_CI") || has("CIRCLECI")))
}

#[derive(Clone, Copy)]
struct Color {
    open: &'static str,
    close: &'static str,
}

const WHITE: Color = Color { open: "\x1b[37m", close: "\x1b[39m" };
const BACKGROUND_RED: Color = Color { open: "\x1b[41m", close: "\x1b[49m" };
const RED: Color = Color { open: "\x1b[31m", close: "\x1b[39m" };
const YELLOW: Color = Color { open: "\x1b[33m", close: "\x1b[39m" };
const GREEN: Color = Color { open: "\x1b[32m", close: "\x1b[39m" };
const BLUE: Color = Color { open: "\x1b[34m", close: "\x1b[39m" };
const GRAY: Color = Color { open: "\x1b[90m", close: "\x1b[39m" };
const CYAN: Color = Color { open: "\x1b[36m", close: "\x1b[39m" };
const MAGENTA: Color = Color { open: "\x1b[35m", close: "\x1b[39m" };

impl Color {
    fn paint(self, text: &str) -> String {
        if text.is_empty() {
            return String::new();
        }
        let first_close = after_utf16_units(text, self.open.len() + 1)
            .and_then(|from| text[from..].find(self.close).map(|index| from + index));
        match first_close {
            None => format!("{}{text}{}", self.open, self.close),
            Some(index) => {
                let tail = text[index..].replace(self.close, self.open);
                format!("{}{}{tail}{}", self.open, &text[..index], self.close)
            }
        }
    }
}

fn after_utf16_units(text: &str, units: usize) -> Option<usize> {
    let mut seen = 0;
    text.char_indices()
        .find(|(_, character)| {
            let reached = seen >= units;
            seen += character.len_utf16();
            reached
        })
        .map(|(index, _)| index)
}
