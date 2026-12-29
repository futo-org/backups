use component::{Error, Fields};
use js_compat::{JsDate, JsObject, JsValue, json_parse, to_number};
use telemetry::{error_fields, error_value};

use super::{array, flag, number, text};

const ZOD_MESSAGE: &str = r#"[
  {
    "expected": "number",
    "code": "invalid_type",
    "path": [
      "size"
    ],
    "message": "Invalid input: expected number, received string"
  },
  {
    "expected": "string",
    "code": "invalid_type",
    "path": [
      "name"
    ],
    "message": "Invalid input: expected string, received undefined"
  }
]"#;

pub enum Decoded {
    Value(JsValue),
    Error(Error),
}

impl Decoded {
    pub fn into_value(self) -> JsValue {
        match self {
            Self::Value(value) => value,
            Self::Error(error) => error_value(&error),
        }
    }

    pub fn into_error(self) -> Error {
        match self {
            Self::Error(error) => error,
            Self::Value(value) => panic!("not an error: {value:?}"),
        }
    }

    pub fn into_fields(self) -> Fields {
        match self {
            Self::Error(error) => error_fields(&error),
            Self::Value(JsValue::Object(fields)) => fields,
            Self::Value(value) => panic!("not log fields: {value:?}"),
        }
    }
}

pub fn decode(value: &JsValue) -> Decoded {
    let JsValue::Object(object) = value else {
        return Decoded::Value(match value {
            JsValue::Array(values) => values.iter().map(|value| decode(value).into_value()).collect::<Vec<_>>().into(),
            other => other.clone(),
        });
    };
    match object.get("$").and_then(JsValue::as_str) {
        None => Decoded::Value(decode_object(object).into()),
        Some("undefined") => Decoded::Value(JsValue::Undefined),
        Some("number") => Decoded::Value(to_number(text(value, "value").unwrap()).into()),
        Some("date") => Decoded::Value(JsDate(number(value, "value").unwrap() as i64).into()),
        Some("error") => Decoded::Error(decode_error(value)),
        Some(tag) => panic!("unknown tag {tag}"),
    }
}

pub fn decode_optional(value: Option<&JsValue>) -> JsValue {
    value.map(|value| decode(value).into_value()).unwrap_or_default()
}

fn decode_object(object: &JsObject) -> JsObject {
    let mut decoded = JsObject::new();
    for (key, value) in object.iter() {
        match decode(value) {
            Decoded::Error(error) if key == "err" => decoded.extend(error_fields(&error)),
            other => {
                decoded.insert(key, other.into_value());
            }
        }
    }
    decoded
}

fn refused_connection() -> Error {
    let refused = |address: &str| {
        Error::plain(format!("connect ECONNREFUSED {address}:2"))
            .with_field("errno", -61)
            .with_field("code", "ECONNREFUSED")
            .with_field("syscall", "connect")
            .with_field("address", address)
            .with_field("port", 2)
            .with_code("ECONNREFUSED")
    };
    Error::aggregate(vec![refused("::1"), refused("127.0.0.1")])
}

fn driver_error(value: &JsValue) -> Option<Error> {
    let message = text(value, "message").unwrap_or_default();
    let fields = value.get("fields").and_then(JsValue::as_object).map(decode_object);
    Some(match text(value, "class")? {
        "PostgresError" => fields
            .unwrap_or_default()
            .into_entries()
            .fold(Error::new("PostgresError", message), |error, (name, field)| error.with_field(&name, field)),
        "ZodError" => Error::new("ZodError", ZOD_MESSAGE).with_field("issues", json_parse(ZOD_MESSAGE).unwrap()),
        "AbortError" => Error::aborted(),
        "AbortedSleep" => {
            Error::new("AbortError", "The operation was aborted").with_code("ABORT_ERR").with_cause(Error::aborted())
        }
        "TimeoutError" => Error::timed_out(),
        "RefusedAddresses" => Error::type_error("fetch failed").with_cause(refused_connection()),
        "RefusedConnection" => refused_connection(),
        "AggregateError" => {
            let errors = array(value, "errors").iter().map(|error| decode(error).into_error()).collect();
            Error::new("AggregateError", message).with_errors(errors)
        }
        "FailedFetch" => Error::type_error("fetch failed").with_cause(Error::plain("bad port")),
        "HttpException" => {
            let body = fields.map_or_else(|| message.into(), JsValue::Object);
            let message = body.get("message").and_then(JsValue::as_str).unwrap_or(message).to_owned();
            Error::http_with_body("HttpException", number(value, "status")? as u16, message, body)
        }
        _ => return None,
    })
}

fn decode_error(value: &JsValue) -> Error {
    if let Some(error) = driver_error(value) {
        return error;
    }
    let mut error = if flag(value, "http") { http_error(value) } else { plain_error(value) };
    if let Some(code) = text(value, "code") {
        error = error.with_code(code);
    }
    if let Some(JsValue::Object(fields)) = value.get("fields") {
        for (name, field) in decode_object(fields).into_entries() {
            error = error.with_field(&name, field);
        }
    }
    match value.get("cause") {
        Some(cause) => error.with_cause(decode(cause).into_error()),
        None => error,
    }
}

fn plain_error(value: &JsValue) -> Error {
    let message = text(value, "message").unwrap_or_default();
    match text(value, "class").unwrap() {
        "Error" => Error::plain(message),
        "TypeError" => Error::type_error(message),
        "RangeError" => Error::new("RangeError", message),
        "BackupError" => Error::new("BackupError", message).with_name("Error"),
        "error" => Error::new("error", message).with_name("Error"),
        class => panic!("unknown class {class}"),
    }
}

fn http_error(value: &JsValue) -> Error {
    let (class, status, reason) = match text(value, "class").unwrap() {
        "BadRequestException" => ("BadRequestException", 400, "Bad Request"),
        "UnauthorizedException" => ("UnauthorizedException", 401, "Unauthorized"),
        "NotFoundException" => ("NotFoundException", 404, "Not Found"),
        "InternalServerErrorException" => ("InternalServerErrorException", 500, "Internal Server Error"),
        "ServiceUnavailableException" => ("ServiceUnavailableException", 503, "Service Unavailable"),
        class => panic!("unknown class {class}"),
    };
    match text(value, "message") {
        Some(message) => Error::http(class, status, reason, message),
        None => Error::http_without_message(class, status, reason),
    }
}
