use std::fmt;
use std::sync::Arc;

use js_compat::{JsObject, JsValue};

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Clone, Debug, PartialEq)]
pub struct HttpBody {
    pub status: u16,
    pub body: JsValue,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ForeignRef(pub u32);

#[derive(Clone)]
pub struct Error(Arc<Inner>);

#[derive(Clone, Debug)]
struct Inner {
    class: &'static str,
    message: String,
    http: Option<HttpBody>,
    code: Option<String>,
    upstream_status: Option<u16>,
    fields: JsObject,
    foreign: Option<ForeignRef>,
    cause: Option<Error>,
}

macro_rules! http_exceptions {
    ($($constructor:ident, $class:literal, $status:literal, $reason:literal;)*) => {
        impl Error {
            $(
                pub fn $constructor(message: impl Into<String>) -> Self {
                    Self::http($class, $status, $reason, message)
                }
            )*
        }
    };
}

http_exceptions! {
    bad_request, "BadRequestException", 400, "Bad Request";
    unauthorized_with, "UnauthorizedException", 401, "Unauthorized";
    forbidden, "ForbiddenException", 403, "Forbidden";
    not_found, "NotFoundException", 404, "Not Found";
    conflict, "ConflictException", 409, "Conflict";
    gone, "GoneException", 410, "Gone";
    payload_too_large, "PayloadTooLargeException", 413, "Payload Too Large";
    internal_server_error, "InternalServerErrorException", 500, "Internal Server Error";
    not_implemented, "NotImplementedException", 501, "Not Implemented";
    bad_gateway, "BadGatewayException", 502, "Bad Gateway";
    service_unavailable, "ServiceUnavailableException", 503, "Service Unavailable";
}

impl Error {
    pub fn new(class: &'static str, message: impl Into<String>) -> Self {
        Self(Arc::new(Inner {
            class,
            message: message.into(),
            http: None,
            code: None,
            upstream_status: None,
            fields: JsObject::new(),
            foreign: None,
            cause: None,
        }))
    }

    pub fn plain(message: impl Into<String>) -> Self {
        Self::new("Error", message)
    }

    pub fn http(class: &'static str, status: u16, reason: &str, message: impl Into<String>) -> Self {
        let message = message.into();
        let body = JsObject::new().with("message", message.as_str()).with("error", reason).with("statusCode", status);
        Self::http_with_body(class, status, message, body)
    }

    pub fn http_without_message(class: &'static str, status: u16, reason: &str) -> Self {
        let body = JsObject::new().with("message", reason).with("statusCode", status);
        Self::http_with_body(class, status, reason, body)
    }

    pub fn unauthorized() -> Self {
        Self::http_without_message("UnauthorizedException", 401, "Unauthorized")
    }

    pub fn http_with_body(
        class: &'static str,
        status: u16,
        message: impl Into<String>,
        body: impl Into<JsValue>,
    ) -> Self {
        Self::new(class, message).edit(|inner| inner.http = Some(HttpBody { status, body: body.into() }))
    }

    pub fn foreign(reference: ForeignRef, class: &'static str, message: impl Into<String>) -> Self {
        Self::new(class, message).edit(|inner| inner.foreign = Some(reference))
    }

    fn edit(mut self, change: impl FnOnce(&mut Inner)) -> Self {
        change(Arc::make_mut(&mut self.0));
        self
    }

    pub fn with_code(self, code: impl Into<String>) -> Self {
        self.edit(|inner| inner.code = Some(code.into()))
    }

    pub fn with_upstream_status(self, status: u16) -> Self {
        self.edit(|inner| inner.upstream_status = Some(status))
    }

    pub fn with_field(self, name: &str, value: impl Into<JsValue>) -> Self {
        self.edit(|inner| {
            inner.fields.insert(name, value);
        })
    }

    pub fn with_cause(self, cause: Error) -> Self {
        self.edit(|inner| inner.cause = Some(cause))
    }

    pub fn with_http(self, http: HttpBody) -> Self {
        self.edit(|inner| inner.http = Some(http))
    }

    pub fn class(&self) -> &'static str {
        self.0.class
    }

    pub fn message(&self) -> &str {
        &self.0.message
    }

    pub fn status(&self) -> Option<u16> {
        self.0.http.as_ref().map(|http| http.status)
    }

    pub fn http_body(&self) -> Option<&HttpBody> {
        self.0.http.as_ref()
    }

    pub fn code(&self) -> Option<&str> {
        self.0.code.as_deref()
    }

    pub fn upstream_status(&self) -> Option<u16> {
        self.0.upstream_status
    }

    pub fn fields(&self) -> &JsObject {
        &self.0.fields
    }

    pub fn foreign_ref(&self) -> Option<ForeignRef> {
        self.0.foreign
    }

    pub fn cause(&self) -> Option<&Error> {
        self.0.cause.as_ref()
    }

    pub fn is(&self, class: &str) -> bool {
        self.0.class == class
    }
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.class(), self.message()) {
            (class, "") => formatter.write_str(class),
            (class, message) => write!(formatter, "{class}: {message}"),
        }
    }
}

impl fmt::Debug for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(&self.0, formatter)
    }
}

impl std::error::Error for Error {}
