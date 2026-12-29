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
    parents: Vec<&'static str>,
    name: &'static str,
    message: String,
    http: Option<HttpBody>,
    code: Option<String>,
    upstream_status: Option<u16>,
    fields: JsObject,
    foreign: Option<ForeignRef>,
    cause: Option<Error>,
    errors: Vec<Error>,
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
    pub const NON_ERROR: &'static str = "NonError";

    pub fn new(class: &'static str, message: impl Into<String>) -> Self {
        Self(Arc::new(Inner {
            class,
            parents: Vec::new(),
            name: class,
            message: message.into(),
            http: None,
            code: None,
            upstream_status: None,
            fields: JsObject::new(),
            foreign: None,
            cause: None,
            errors: Vec::new(),
        }))
    }

    pub fn plain(message: impl Into<String>) -> Self {
        Self::new("Error", message)
    }

    pub fn type_error(message: impl Into<String>) -> Self {
        Self::new("TypeError", message)
    }

    pub fn aborted() -> Self {
        Self::new("AbortError", "This operation was aborted")
    }

    pub fn timed_out() -> Self {
        Self::new("TimeoutError", "The operation was aborted due to timeout")
    }

    /// What Node rejects with when every address of a host refused the connection.
    pub fn aggregate(errors: Vec<Error>) -> Self {
        let code = errors.first().and_then(|first| first.code().map(str::to_owned));
        let aggregate = Self::new("AggregateError", "").with_errors(errors);
        match code {
            Some(code) => aggregate.with_field("code", code.as_str()).with_code(code),
            None => aggregate,
        }
    }

    pub fn http(class: &'static str, status: u16, reason: &str, message: impl Into<String>) -> Self {
        let message = message.into();
        if message.is_empty() {
            return Self::http_without_message(class, status, reason);
        }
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

    fn edit(mut self, change: impl FnOnce(&mut Inner)) -> Self {
        let inner = Arc::make_mut(&mut self.0);
        inner.foreign = None;
        change(inner);
        self
    }

    pub fn with_foreign_ref(self, reference: ForeignRef) -> Self {
        self.edit(|inner| inner.foreign = Some(reference))
    }

    pub fn with_class(self, class: &'static str) -> Self {
        self.edit(|inner| {
            inner.parents.insert(0, inner.class);
            inner.class = class;
            inner.name = class;
        })
    }

    pub fn with_parents(self, parents: impl IntoIterator<Item = &'static str>) -> Self {
        self.edit(|inner| inner.parents.extend(parents))
    }

    pub fn with_name(self, name: &'static str) -> Self {
        self.edit(|inner| inner.name = name)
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

    pub fn with_errors(self, errors: Vec<Error>) -> Self {
        self.edit(|inner| inner.errors = errors)
    }

    pub fn with_cause(self, cause: Error) -> Self {
        self.edit(|inner| inner.cause = Some(cause))
    }

    pub fn with_http(self, http: HttpBody) -> Self {
        self.edit(|inner| inner.http = Some(http))
    }

    pub fn without_http(self) -> Self {
        self.edit(|inner| inner.http = None)
    }

    pub fn class(&self) -> &'static str {
        self.0.class
    }

    pub fn name(&self) -> &'static str {
        self.0.name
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

    pub fn errors(&self) -> &[Error] {
        &self.0.errors
    }

    pub fn is_error(&self) -> bool {
        self.0.class != Self::NON_ERROR
    }

    pub fn is(&self, class: &str) -> bool {
        self.0.class == class
    }

    pub fn is_instance_of(&self, class: &str) -> bool {
        self.is(class) || self.0.parents.contains(&class)
    }
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.name(), self.message()) {
            ("ZodError", message) => formatter.write_str(message),
            (name, "") => formatter.write_str(name),
            (name, message) => write!(formatter, "{name}: {message}"),
        }
    }
}

impl fmt::Debug for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(&self.0, formatter)
    }
}

impl std::error::Error for Error {}

#[cfg(test)]
mod tests {
    use super::{Error, ForeignRef};

    #[test]
    fn an_edited_foreign_error_is_a_new_error() {
        let thrown = Error::plain("boom").with_foreign_ref(ForeignRef(7));
        assert_eq!(thrown.foreign_ref(), Some(ForeignRef(7)));
        assert_eq!(thrown.clone().with_code("E").foreign_ref(), None);
        assert_eq!(thrown.foreign_ref(), Some(ForeignRef(7)));
    }

    #[test]
    fn a_renamed_class_still_extends_the_first_one() {
        let error = Error::bad_request("no").with_class("QuotaException");
        assert!(error.is("QuotaException") && !error.is("BadRequestException"));
        assert!(error.is_instance_of("QuotaException") && error.is_instance_of("BadRequestException"));
        assert!(!error.is_instance_of("NotFoundException"));
    }
}
