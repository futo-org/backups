use std::net::SocketAddr;
use std::time::Duration;

use component::Error;
use js_compat::{JsObject, JsValue};

use super::parser::Failure;

/// The constructors of undici assign the name and the code, which makes them visible fields.
fn undici(name: &'static str, code: &str, message: impl Into<String>) -> Error {
    Error::new(name, message).with_code(code).with_field("name", name).with_field("code", code)
}

/// Without an argument they assign the message too.
fn standard(name: &'static str, code: &str, message: &str) -> Error {
    undici(name, code, message).with_field("message", message)
}

pub fn failed(cause: Error) -> Error {
    Error::type_error("fetch failed").with_cause(cause)
}

pub fn terminated(cause: Error) -> Error {
    Error::type_error("terminated").with_cause(cause)
}

pub fn invalid_argument(message: impl Into<String>) -> Error {
    undici("InvalidArgumentError", "UND_ERR_INVALID_ARG", message)
}

pub fn not_supported(message: &str) -> Error {
    undici("NotSupportedError", "UND_ERR_NOT_SUPPORTED", message)
}

pub fn informational(message: impl Into<String>) -> Error {
    undici("InformationalError", "UND_ERR_INFO", message)
}

pub fn connect_timeout(attempted: &[String], host: &str, port: u16, limit_ms: u128) -> Error {
    let tried = match attempted {
        [] => format!("address: {host}:{port}"),
        attempted => format!("addresses: {}", attempted.join(", ")),
    };
    let message = format!("Connect Timeout Error (attempted {tried}, timeout: {limit_ms}ms)");
    undici("ConnectTimeoutError", "UND_ERR_CONNECT_TIMEOUT", message)
}

pub fn headers_timeout() -> Error {
    standard("HeadersTimeoutError", "UND_ERR_HEADERS_TIMEOUT", "Headers Timeout Error")
}

pub fn body_timeout() -> Error {
    standard("BodyTimeoutError", "UND_ERR_BODY_TIMEOUT", "Body Timeout Error")
}

pub fn http2_headers_timeout(patience: Duration) -> Error {
    let message = format!("HTTP/2: \"headers timeout after {}\"", patience.as_millis());
    undici("HeadersTimeoutError", "UND_ERR_HEADERS_TIMEOUT", message.clone()).with_field("message", message)
}

pub fn http2_body_timeout(patience: Duration) -> Error {
    let message = format!("HTTP/2: \"stream timeout after {}\"", patience.as_millis());
    undici("BodyTimeoutError", "UND_ERR_BODY_TIMEOUT", message.clone()).with_field("message", message)
}

pub fn length_mismatch() -> Error {
    standard(
        "ResponseContentLengthMismatchError",
        "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
        "Response body length does not match content-length header",
    )
}

/// What `connection.destroy()` aborts a response with.
pub fn abandoned() -> Error {
    Error::new("AbortError", "The operation was aborted.")
}

pub fn invalid_url(input: &str, base: Option<&str>) -> Error {
    let error = Error::type_error("Invalid URL")
        .with_code("ERR_INVALID_URL")
        .with_field("code", "ERR_INVALID_URL")
        .with_field("input", input);
    match base {
        Some(base) => error.with_field("base", base),
        None => error,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct SocketInfo {
    pub local: SocketAddr,
    pub remote: SocketAddr,
    pub written: u64,
    pub read: u64,
}

impl SocketInfo {
    fn describe(&self) -> JsObject {
        JsObject::new()
            .with("localAddress", self.local.ip().to_string())
            .with("localPort", self.local.port())
            .with("remoteAddress", self.remote.ip().to_string())
            .with("remotePort", self.remote.port())
            .with("remoteFamily", if self.remote.is_ipv4() { "IPv4" } else { "IPv6" })
            .with("timeout", JsValue::Undefined)
            .with("bytesWritten", self.written as f64)
            .with("bytesRead", self.read as f64)
    }
}

pub fn socket(message: impl Into<String>, info: &SocketInfo) -> Error {
    undici("SocketError", "UND_ERR_SOCKET", message).with_field("socket", info.describe())
}

pub fn response(failure: Failure, info: &SocketInfo) -> Error {
    match failure {
        Failure::BadResponse => socket("bad response", info),
        Failure::BadUpgrade => socket("bad upgrade", info),
        Failure::UnaskedUpgrade => {
            Error::new("AssertionError", "The expression evaluated to a falsy value:\n\n  assert(upgrade)\n")
                .with_code("ERR_ASSERTION")
                .with_field("generatedMessage", true)
                .with_field("code", "ERR_ASSERTION")
                .with_field("actual", false)
                .with_field("expected", true)
                .with_field("operator", "==")
                .with_field("diff", "simple")
        }
        Failure::HeadersOverflow => {
            standard("HeadersOverflowError", "UND_ERR_HEADERS_OVERFLOW", "Headers Overflow Error")
        }
        Failure::LengthMismatch => length_mismatch(),
        Failure::Protocol { reason, rest } => {
            let message = format!("Response does not match the HTTP/1.1 protocol ({reason})");
            Error::new("HTTPParserError", message)
                .with_field("name", "HTTPParserError")
                .with_field("code", JsValue::Undefined)
                .with_field("data", &*String::from_utf8_lossy(&rest))
        }
    }
}
