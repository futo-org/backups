use component::{Error, HttpResponse};
use js_compat::urls::UrlSearchParams;
use js_compat::{JsObject, JsValue};

const CLIENT_ERROR: &str = "ClientError";
pub const RESPONSE_BODY_ERROR: &str = "ResponseBodyError";
const CHALLENGE_ERROR: &str = "WWWAuthenticateChallengeError";
const AUTHORIZATION_RESPONSE_ERROR: &str = "AuthorizationResponseError";
const OPERATION_PROCESSING_ERROR: &str = "OperationProcessingError";
const UNSUPPORTED_OPERATION_ERROR: &str = "UnsupportedOperationError";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Code {
    HttpRequestForbidden,
    InvalidResponse,
    InvalidServerMetadata,
    JsonAttributeComparison,
    JwtClaimComparison,
    JwtTimestampCheck,
    MissingServerMetadata,
    ParseError,
    RequestProtocolForbidden,
    ResponseIsNotConform,
    ResponseIsNotJson,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::HttpRequestForbidden => "OAUTH_HTTP_REQUEST_FORBIDDEN",
            Self::InvalidResponse => "OAUTH_INVALID_RESPONSE",
            Self::InvalidServerMetadata => "OAUTH_INVALID_SERVER_METADATA",
            Self::JsonAttributeComparison => "OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED",
            Self::JwtClaimComparison => "OAUTH_JWT_CLAIM_COMPARISON_FAILED",
            Self::JwtTimestampCheck => "OAUTH_JWT_TIMESTAMP_CHECK_FAILED",
            Self::MissingServerMetadata => "OAUTH_MISSING_SERVER_METADATA",
            Self::ParseError => "OAUTH_PARSE_ERROR",
            Self::RequestProtocolForbidden => "OAUTH_REQUEST_PROTOCOL_FORBIDDEN",
            Self::ResponseIsNotConform => "OAUTH_RESPONSE_IS_NOT_CONFORM",
            Self::ResponseIsNotJson => "OAUTH_RESPONSE_IS_NOT_JSON",
        }
    }

    /// What openid-client says instead of the message of oauth4webapi.
    fn message(self) -> Option<&'static str> {
        Some(match self {
            Self::HttpRequestForbidden => "only requests to HTTPS are allowed",
            Self::InvalidResponse => "invalid response encountered",
            Self::JsonAttributeComparison => "unexpected JSON attribute value encountered",
            Self::JwtClaimComparison => "unexpected JWT claim value encountered",
            Self::JwtTimestampCheck => "JWT timestamp claim value failed validation",
            Self::ParseError => "parsing error occured",
            Self::RequestProtocolForbidden => "only requests to HTTP or HTTPS are allowed",
            Self::ResponseIsNotConform => "unexpected HTTP response status code",
            Self::ResponseIsNotJson => "unexpected response content-type",
            Self::InvalidServerMetadata | Self::MissingServerMetadata => return None,
        })
    }

    const REWORDED: [Self; 9] = [
        Self::HttpRequestForbidden,
        Self::InvalidResponse,
        Self::JsonAttributeComparison,
        Self::JwtClaimComparison,
        Self::JwtTimestampCheck,
        Self::ParseError,
        Self::RequestProtocolForbidden,
        Self::ResponseIsNotConform,
        Self::ResponseIsNotJson,
    ];
}

fn named(class: &'static str, message: impl Into<String>, code: Option<&str>) -> Error {
    let error = Error::new(class, message).with_parents(["Error"]);
    let error = match code {
        Some(code) => error.with_code(code).with_field("code", code),
        None => error,
    };
    error.with_field("name", class)
}

pub fn processing(message: impl Into<String>, code: impl Into<Option<Code>>) -> Error {
    named(OPERATION_PROCESSING_ERROR, message, code.into().map(Code::as_str))
}

pub fn unsupported(message: &str) -> Error {
    named(UNSUPPORTED_OPERATION_ERROR, message, Some("OAUTH_UNSUPPORTED_OPERATION"))
}

pub fn client_error(message: impl Into<String>, code: Option<&str>, cause: Error) -> Error {
    named(CLIENT_ERROR, message, code).with_cause(cause)
}

pub fn detail(object: JsObject) -> Error {
    object
        .into_entries()
        .fold(Error::new(Error::NON_ERROR, ""), |detail, (name, value)| detail.with_field(&name, value))
}

pub fn response_cause(response: &HttpResponse) -> Error {
    Error::new(Error::NON_ERROR, "").with_upstream_status(response.status)
}

pub fn response_error(message: impl Into<String>, code: Code, response: &HttpResponse) -> Error {
    processing(message, code).with_cause(response_cause(response))
}

pub fn invalid_argument(message: impl Into<String>, code: &str) -> Error {
    Error::type_error(message).with_code(code).with_field("code", code)
}

pub fn response_body_error(body: JsObject, status: u16) -> Error {
    let field = |name: &str| body.get(name).cloned().unwrap_or_default();
    let (code, error, description) = ("OAUTH_RESPONSE_BODY_ERROR", field("error"), field("error_description"));
    Error::new(RESPONSE_BODY_ERROR, "server responded with an error in the response body")
        .with_parents(["Error"])
        .with_code(code)
        .with_upstream_status(status)
        .with_field("cause", body)
        .with_field("code", code)
        .with_field("error", error)
        .with_field("status", status)
        .with_field("error_description", description)
        .with_field("name", RESPONSE_BODY_ERROR)
}

pub fn challenge_error(challenges: Vec<JsValue>, status: u16) -> Error {
    let code = "OAUTH_WWW_AUTHENTICATE_CHALLENGE";
    Error::new(CHALLENGE_ERROR, "server responded with a challenge in the WWW-Authenticate HTTP Header")
        .with_parents(["Error"])
        .with_code(code)
        .with_upstream_status(status)
        .with_field("cause", challenges)
        .with_field("code", code)
        .with_field("status", status)
        .with_field("name", CHALLENGE_ERROR)
}

pub fn authorization_response_error(parameters: &UrlSearchParams) -> Error {
    let code = "OAUTH_AUTHORIZATION_RESPONSE_ERROR";
    let field = |name: &str| parameters.get(name).map_or(JsValue::Undefined, JsValue::from);
    Error::new(AUTHORIZATION_RESPONSE_ERROR, "authorization response from the server is an error")
        .with_parents(["Error"])
        .with_code(code)
        .with_field("cause", JsObject::new())
        .with_field("code", code)
        .with_field("error", field("error"))
        .with_field("error_description", field("error_description"))
        .with_field("name", AUTHORIZATION_RESPONSE_ERROR)
}

pub fn is_unauthorized(error: &Error) -> bool {
    let status = match error.class() {
        CHALLENGE_ERROR | RESPONSE_BODY_ERROR => error.upstream_status(),
        CLIENT_ERROR => error.cause().filter(|cause| !cause.is_error()).and_then(Error::upstream_status),
        _ => None,
    };
    status == Some(401)
}

/// The error openid-client throws where oauth4webapi threw this one.
pub fn reworded(error: Error) -> Error {
    match error.class() {
        "TypeError" | CLIENT_ERROR | RESPONSE_BODY_ERROR | AUTHORIZATION_RESPONSE_ERROR | CHALLENGE_ERROR => error,
        OPERATION_PROCESSING_ERROR => reworded_processing(error),
        UNSUPPORTED_OPERATION_ERROR => {
            client_error("unsupported operation", Some("OAUTH_UNSUPPORTED_OPERATION"), error)
        }
        "TimeoutError" => client_error("operation timed out", Some("OAUTH_TIMEOUT"), error),
        "AbortError" => client_error("operation aborted", Some("OAUTH_ABORT"), error),
        _ => client_error("something went wrong", None, error),
    }
}

fn reworded_processing(error: Error) -> Error {
    let text = error.code().map(str::to_owned);
    let code = Code::REWORDED.into_iter().find(|code| Some(code.as_str()) == text.as_deref());
    let message = code.and_then(Code::message).unwrap_or(error.message()).to_owned();
    let is_about_the_response = matches!(code, Some(Code::ResponseIsNotConform | Code::ResponseIsNotJson));
    let cause = error.cause().filter(|_| is_about_the_response).cloned().unwrap_or(error);
    client_error(message, text.as_deref(), cause)
}
