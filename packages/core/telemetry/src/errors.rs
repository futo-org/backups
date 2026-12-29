use component::{Error, Fields, ToJs};
use js_compat::{JsObject, JsValue, to_number};

const CAUSED_BY: &str = "\ncaused by: ";
const DOM_EXCEPTION: &str = "DOMException";
const NAMED_ON_CONSTRUCTION: [&str; 2] = ["PostgresError", "ZodError"];
/// Errors of Node itself, whose stack names the code.
const CODED_IN_STACK: [&str; 4] =
    ["ERR_INVALID_CHAR", "ERR_PARSE_ARGS_INVALID_OPTION_VALUE", "ERR_PARSE_ARGS_UNKNOWN_OPTION", "ERR_SOCKET_BAD_PORT"];
const DOM_EXCEPTION_CONSTANTS: [&str; 25] = [
    "INDEX_SIZE_ERR",
    "DOMSTRING_SIZE_ERR",
    "HIERARCHY_REQUEST_ERR",
    "WRONG_DOCUMENT_ERR",
    "INVALID_CHARACTER_ERR",
    "NO_DATA_ALLOWED_ERR",
    "NO_MODIFICATION_ALLOWED_ERR",
    "NOT_FOUND_ERR",
    "NOT_SUPPORTED_ERR",
    "INUSE_ATTRIBUTE_ERR",
    "INVALID_STATE_ERR",
    "SYNTAX_ERR",
    "INVALID_MODIFICATION_ERR",
    "NAMESPACE_ERR",
    "INVALID_ACCESS_ERR",
    "VALIDATION_ERR",
    "TYPE_MISMATCH_ERR",
    "SECURITY_ERR",
    "NETWORK_ERR",
    "ABORT_ERR",
    "URL_MISMATCH_ERR",
    "QUOTA_EXCEEDED_ERR",
    "TIMEOUT_ERR",
    "INVALID_NODE_TYPE_ERR",
    "DATA_CLONE_ERR",
];

pub fn error_fields(error: &Error) -> Fields {
    JsObject::new().with("err", serialize_error(error))
}

pub fn error_value(error: &Error) -> JsValue {
    if component::is_bridged() {
        return error.to_js();
    }
    own_properties(error).into()
}

pub(crate) fn own_message(serialized: &JsObject) -> Option<&str> {
    let message = serialized.get("message")?.as_str()?;
    let stack = serialized.get("stack").and_then(JsValue::as_str).unwrap_or_default();
    match stack.split_once(CAUSED_BY) {
        Some((own, _)) => Some(own.split_once(": ").map_or("", |(_, message)| message)),
        None => Some(message),
    }
}

pub(crate) fn error_status(error: &Error) -> JsValue {
    let status = error.status().map(JsValue::from);
    status
        .or_else(|| error.fields().get("status").filter(|status| !status.is_nullish()).cloned())
        .or_else(|| error.upstream_status().map(JsValue::from))
        .unwrap_or_else(|| 500.into())
}

pub(crate) fn error_summary(error: &Error) -> JsObject {
    JsObject::new()
        .with("type", error_name(error))
        .with("message", error.message())
        .with("code", error_code(error))
        .with("cause", error_cause(error))
        .with("retriable", retriable(error))
}

fn error_cause(error: &Error) -> JsValue {
    match error.cause() {
        Some(cause) => error_value(cause),
        None => error.fields().get("cause").cloned().unwrap_or_default(),
    }
}

pub(crate) fn is_client_error(status: &JsValue) -> bool {
    match status {
        JsValue::Number(status) => *status < 500.0,
        JsValue::String(status) => to_number(status) < 500.0,
        _ => false,
    }
}

pub(crate) fn error_name(error: &Error) -> &str {
    error.fields().get("name").and_then(JsValue::as_str).unwrap_or(error.name())
}

pub(crate) fn constructor_name(error: &Error) -> &str {
    if dom_exception_code(error).is_some() { DOM_EXCEPTION } else { error.class() }
}

pub(crate) fn is_thrown_without_frames(error: &Error) -> bool {
    dom_exception_code(error).is_some() || (error.is("TypeError") && error.message() == "fetch failed")
}

pub(crate) fn http_options(error: &Error) -> JsValue {
    match error.cause() {
        Some(cause) => JsObject::new().with("cause", error_value(cause)).into(),
        None if error.is("HttpException") => JsValue::Undefined,
        None => JsObject::new().into(),
    }
}

pub(crate) fn is_aggregate(error: &Error) -> bool {
    error.is("AggregateError") || !error.errors().is_empty()
}

pub(crate) fn stack(error: &Error) -> String {
    match (error_name(error), error.message()) {
        (name, "") if !error.errors().is_empty() => match error.code() {
            Some(code) => format!("{name} [{code}]: "),
            None => name.to_owned(),
        },
        (name, "") => name.to_owned(),
        (name, message) => match error.code().filter(|code| CODED_IN_STACK.contains(code)) {
            Some(code) => format!("{name} [{code}]: {message}"),
            None => format!("{name}: {message}"),
        },
    }
}

fn error_code(error: &Error) -> JsValue {
    match (error.fields().get("code"), error.code()) {
        (Some(code), _) => code.clone(),
        (None, Some(code)) => code.into(),
        (None, None) => dom_exception_code(error).map_or(JsValue::Undefined, JsValue::from),
    }
}

fn dom_exception_code(error: &Error) -> Option<u8> {
    if error.code().is_some() || error.fields().contains_key("code") {
        return None;
    }
    match error.class() {
        "AbortError" => Some(20),
        "TimeoutError" => Some(23),
        _ => None,
    }
}

fn retriable(error: &Error) -> JsValue {
    error.fields().get("retriable").filter(|value| !value.is_nullish()).cloned().unwrap_or(JsValue::Bool(false))
}

fn own_properties(error: &Error) -> JsObject {
    let mut own = JsObject::new();
    if let Some(http) = error.http_body() {
        own = own.with("response", http.body.clone()).with("status", http.status).with("options", http_options(error));
        if let Some(cause) = error.cause() {
            own.insert("cause", error_value(cause));
        }
        own.insert("message", error.message());
        own.insert("name", error_name(error));
    }
    own.extend(assigned_properties(error));
    own
}

pub(crate) fn assigned_properties(error: &Error) -> JsObject {
    let mut own = JsObject::new();
    let fields = error.fields();
    if NAMED_ON_CONSTRUCTION.contains(&error.class()) {
        own.insert("name", error_name(error));
    }
    if error.is("ZodError") {
        own.insert("message", error.message());
    }
    if let Some(code) = error.code().filter(|_| !fields.contains_key("code")) {
        own.insert("code", code);
        if error.is("AbortError") {
            own.insert("name", error_name(error));
        }
    }
    for (key, value) in fields.iter().filter(|(key, _)| !is_hidden(error, key)) {
        own.insert(key, value.clone());
    }
    own
}

fn is_hidden(error: &Error, key: &str) -> bool {
    matches!((error.class(), key), ("AggregateError", "errors") | ("ZodError", "issues"))
}

fn dom_exception_properties(error: &Error) -> JsObject {
    let Some(code) = dom_exception_code(error) else { return JsObject::new() };
    let named = JsObject::new().with("name", error_name(error)).with("code", code);
    (1_u8..).zip(DOM_EXCEPTION_CONSTANTS).fold(named, |properties, (value, name)| properties.with(name, value))
}

fn serialize_error(error: &Error) -> JsObject {
    let causes =
        || std::iter::successors(Some(error), |error| error.cause().filter(|cause| is_error_like_cause(cause)));
    let messages: Vec<_> = causes().map(Error::message).collect();
    let stacks: Vec<_> = causes().map(stack).collect();
    let mut serialized = JsObject::new()
        .with("type", constructor_name(error))
        .with("message", messages.join(": "))
        .with("stack", stacks.join(CAUSED_BY));
    if let Some(errors) = aggregate_errors(error) {
        serialized.insert("aggregateErrors", errors);
    }
    let mut own = own_properties(error);
    if error.cause().is_some() {
        own.remove("cause");
    }
    copy_properties(&mut serialized, &own);
    copy_properties(&mut serialized, &dom_exception_properties(error));
    serialized
}

fn is_error_like_cause(cause: &Error) -> bool {
    cause.is_error() || !cause.message().is_empty()
}

fn aggregate_errors(error: &Error) -> Option<Vec<JsValue>> {
    if is_aggregate(error) {
        return Some(error.errors().iter().map(|error| serialize_error(error).into()).collect());
    }
    Some(error.fields().get("errors")?.as_array()?.iter().map(serialize_value).collect())
}

fn copy_properties(serialized: &mut JsObject, own: &JsObject) {
    for (key, value) in own.iter() {
        if serialized.get(key).is_none_or(JsValue::is_undefined) {
            serialized.insert(key, serialize_value(value));
        }
    }
}

fn serialize_value(value: &JsValue) -> JsValue {
    match value {
        JsValue::Object(object) if is_error_like(object) => serialize_error_like(object).into(),
        other => other.clone(),
    }
}

fn is_error_like(object: &JsObject) -> bool {
    matches!(object.get("message"), Some(JsValue::String(_)))
}

fn error_like_cause(object: &JsObject) -> Option<&JsObject> {
    object.get("cause")?.as_object().filter(|cause| is_error_like(cause))
}

fn serialize_error_like(object: &JsObject) -> JsObject {
    let causes = || std::iter::successors(Some(object), |object| error_like_cause(object));
    let join = |key: &str, separator: &str| {
        let parts: Vec<_> = causes().map(|cause| cause.get(key).and_then(JsValue::as_str).unwrap_or("")).collect();
        parts.join(separator)
    };
    let mut serialized = JsObject::new()
        .with("type", "Object")
        .with("message", join("message", ": "))
        .with("stack", join("stack", CAUSED_BY));
    if let Some(errors) = object.get("errors").and_then(JsValue::as_array) {
        serialized.insert("aggregateErrors", errors.iter().map(serialize_value).collect::<Vec<_>>());
    }
    let mut own = object.clone();
    if error_like_cause(object).is_some() {
        own.remove("cause");
    }
    copy_properties(&mut serialized, &own);
    serialized
}
