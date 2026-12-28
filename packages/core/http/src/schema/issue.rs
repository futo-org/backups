use std::sync::Arc;

use component::Error;
use js_compat::{JsObject, JsValue, number_to_string};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Flow {
    Unset,
    Continue,
    Abort,
}

pub(super) struct Issue {
    pub fields: JsObject,
    pub path: Vec<JsValue>,
    pub received: &'static str,
    pub message: Option<Arc<str>>,
    pub flow: Flow,
}

impl Issue {
    pub fn new(fields: JsObject, input: &JsValue, message: Option<&Arc<str>>, flow: Flow) -> Self {
        Self { fields, path: Vec::new(), received: type_name(input), message: message.cloned(), flow }
    }

    pub fn invalid_type(expected: &str, input: &JsValue, message: Option<&Arc<str>>) -> Self {
        Self::new(JsObject::new().with("expected", expected).with("code", "invalid_type"), input, message, Flow::Unset)
    }

    pub fn at(mut self, path: impl IntoIterator<Item = JsValue>) -> Self {
        self.fields.insert("path", JsValue::Undefined);
        self.path = path.into_iter().collect();
        self.path.reverse();
        self
    }

    pub fn prefix(&mut self, segment: JsValue) {
        self.path.push(segment);
    }

    pub fn finish(self) -> JsValue {
        let Self { mut fields, mut path, received, message, .. } = self;
        path.reverse();
        let own = fields.get("message").and_then(JsValue::as_str).is_some_and(|message| !message.is_empty());
        let message = (!own).then(|| match message {
            Some(message) => message.to_string(),
            None => default_message(&fields, received),
        });
        fields.insert("path", path);
        if let Some(message) = message {
            fields.insert("message", message);
        }
        fields.into()
    }
}

pub(super) fn type_name(value: &JsValue) -> &'static str {
    match value {
        JsValue::Undefined => "undefined",
        JsValue::Null => "null",
        JsValue::Bool(_) => "boolean",
        JsValue::Number(number) if number.is_nan() => "NaN",
        JsValue::Number(_) => "number",
        JsValue::String(_) => "string",
        JsValue::Date(_) => "Date",
        JsValue::Array(_) => "array",
        JsValue::Object(_) => "object",
    }
}

fn primitive(value: &JsValue) -> String {
    match value {
        JsValue::String(text) => format!("\"{text}\""),
        other => plain(other),
    }
}

fn plain(value: &JsValue) -> String {
    match value {
        JsValue::String(text) => text.clone(),
        JsValue::Number(number) => number_to_string(*number),
        JsValue::Bool(value) => value.to_string(),
        JsValue::Null => "null".to_owned(),
        _ => "undefined".to_owned(),
    }
}

fn join(values: Option<&JsValue>, separator: &str, render: fn(&JsValue) -> String) -> String {
    let values = values.and_then(JsValue::as_array).unwrap_or_default();
    values.iter().map(render).collect::<Vec<_>>().join(separator)
}

fn sized_unit(origin: &str) -> Option<&'static str> {
    match origin {
        "string" => Some("characters"),
        "array" => Some("items"),
        _ => None,
    }
}

fn format_noun(format: &str) -> &str {
    match format {
        "email" => "email address",
        "url" => "URL",
        "uuid" => "UUID",
        "uuidv4" => "UUIDv4",
        "uuidv6" => "UUIDv6",
        "guid" => "GUID",
        "datetime" => "ISO datetime",
        "date" => "ISO date",
        "time" => "ISO time",
        "duration" => "ISO duration",
        "ipv4" => "IPv4 address",
        "ipv6" => "IPv6 address",
        "regex" | "template_literal" => "input",
        other => other,
    }
}

fn size_message(fields: &JsObject, adjective: &str, limit: &str, operator: char) -> String {
    let text = |key: &str| fields.get(key).map(plain).unwrap_or_default();
    let origin = text("origin");
    let equal = if fields.get("inclusive").and_then(JsValue::as_bool) == Some(true) { "=" } else { "" };
    let bound = text(limit);
    match sized_unit(&origin) {
        Some(unit) => format!("Too {adjective}: expected {origin} to have {operator}{equal}{bound} {unit}"),
        None => format!("Too {adjective}: expected {origin} to be {operator}{equal}{bound}"),
    }
}

fn format_message(fields: &JsObject) -> String {
    let text = |key: &str| fields.get(key).map(plain).unwrap_or_default();
    match text("format").as_str() {
        "starts_with" => format!("Invalid string: must start with \"{}\"", text("prefix")),
        "ends_with" => format!("Invalid string: must end with \"{}\"", text("suffix")),
        "includes" => format!("Invalid string: must include \"{}\"", text("includes")),
        "regex" => format!("Invalid string: must match pattern {}", text("pattern")),
        format => format!("Invalid {}", format_noun(format)),
    }
}

fn default_message(fields: &JsObject, received: &str) -> String {
    let text = |key: &str| fields.get(key).map(plain).unwrap_or_default();
    let values = |key: &str| fields.get(key).and_then(JsValue::as_array).unwrap_or_default();
    match text("code").as_str() {
        "invalid_type" => format!("Invalid input: expected {}, received {received}", text("expected")),
        "invalid_value" => match values("values") {
            [only] => format!("Invalid input: expected {}", primitive(only)),
            _ => format!("Invalid option: expected one of {}", join(fields.get("values"), "|", primitive)),
        },
        "too_big" => size_message(fields, "big", "maximum", '<'),
        "too_small" => size_message(fields, "small", "minimum", '>'),
        "invalid_format" => format_message(fields),
        "not_multiple_of" => format!("Invalid number: must be a multiple of {}", text("divisor")),
        "unrecognized_keys" => {
            let plural = if values("keys").len() > 1 { "s" } else { "" };
            format!("Unrecognized key{plural}: {}", join(fields.get("keys"), ", ", primitive))
        }
        "invalid_key" => format!("Invalid key in {}", text("origin")),
        "invalid_union" if !values("options").is_empty() => {
            let options = join(fields.get("options"), " | ", |option| format!("'{}'", plain(option)));
            format!("Invalid discriminator value. Expected {options}")
        }
        _ => "Invalid input".to_owned(),
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ZodError {
    Issues(JsValue),
    /// A one-way transform was reached while encoding.
    Unidirectional,
}

impl ZodError {
    pub(super) fn new(issues: Vec<Issue>) -> Self {
        Self::Issues(issues.into_iter().map(Issue::finish).collect::<Vec<_>>().into())
    }

    pub fn issues(&self) -> &[JsValue] {
        match self {
            Self::Issues(issues) => issues.as_array().unwrap_or_default(),
            Self::Unidirectional => &[],
        }
    }

    pub fn into_validation_exception(self) -> Error {
        let body = JsObject::new().with("statusCode", 400).with("message", "Validation failed");
        let body = match self {
            Self::Issues(issues) => body.with("errors", issues),
            Self::Unidirectional => body,
        };
        Error::http_with_body("ZodValidationException", 400, "Validation failed", body)
    }

    pub fn into_serialization_exception(self) -> Error {
        Error::http_without_message("ZodSerializationException", 500, "Internal Server Error")
    }
}
