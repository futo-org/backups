use component::Error;
use js_compat::{JsObject, JsValue};

use super::TIMEOUT;
use crate::utils::js::error_like;

pub const STRIPE_ERROR: &str = "StripeError";
pub const STRIPE_CARD_ERROR: &str = "StripeCardError";
const STRIPE_API_ERROR: &str = "StripeAPIError";
const STRIPE_CONNECTION_ERROR: &str = "StripeConnectionError";
const STRIPE_OAUTH_ERROR: &str = "StripeOAuthError";
const TIMEOUT_CODE: &str = "ETIMEDOUT";

const RAW_FIELDS: [&str; 15] = [
    "advice_code",
    "charge",
    "code",
    "decline_code",
    "doc_url",
    "network_advice_code",
    "network_decline_code",
    "param",
    "payment_intent",
    "payment_method",
    "payment_method_type",
    "request_log_url",
    "setup_intent",
    "source",
    "user_message",
];

fn stripe_error(class: &'static str, raw: JsObject) -> Error {
    let field = |name: &str| raw.get(name).cloned().unwrap_or_default();
    let text = |name: &str| raw.get(name).and_then(JsValue::as_str).unwrap_or_default();
    let message = match text("requestId") {
        "" => text("message").to_owned(),
        request_id => format!("[{request_id}] {}", text("message")),
    };
    let mut error = Error::new(class, message).with_name("Error");
    if class != STRIPE_ERROR {
        error = error.with_parents([STRIPE_ERROR]);
    }
    error = error.with_parents(["Error"]).with_field("type", class).with_field("raw", raw.clone());
    for (name, raw_name) in [
        ("rawType", "type"),
        ("detail", "detail"),
        ("headers", "headers"),
        ("requestId", "requestId"),
        ("statusCode", "statusCode"),
        ("userMessage", "user_message"),
    ] {
        error = error.with_field(name, field(raw_name));
    }
    for name in RAW_FIELDS {
        error = error.with_field(name, field(name));
    }
    if class == STRIPE_CARD_ERROR && field("decline_code").is_nullish() {
        error = error.with_field("decline_code", "");
    }
    match raw.get("code").and_then(JsValue::as_str) {
        Some(code) => error.with_code(code),
        None => error,
    }
}

pub fn api_error(status: u16, raw: JsObject) -> Error {
    let is_code = |code: &str| raw.get("code").and_then(JsValue::as_str) == Some(code);
    let is_type = |kind: &str| raw.get("type").and_then(JsValue::as_str) == Some(kind);
    let class = match status {
        429 => "StripeRateLimitError",
        400 if is_code("rate_limit") => "StripeRateLimitError",
        400 | 404 if is_type("idempotency_error") => "StripeIdempotencyError",
        400 | 404 => "StripeInvalidRequestError",
        401 => "StripeAuthenticationError",
        402 => STRIPE_CARD_ERROR,
        403 => "StripePermissionError",
        _ => STRIPE_API_ERROR,
    };
    stripe_error(class, raw)
}

pub fn oauth_error(raw: JsObject) -> Error {
    let class = match raw.get("type").and_then(JsValue::as_str).unwrap_or_default() {
        "invalid_grant" => "StripeInvalidGrantError",
        "invalid_client" => "StripeInvalidClientError",
        "invalid_request" => "StripeOAuthInvalidRequestError",
        "invalid_scope" => "StripeInvalidScopeError",
        "unsupported_grant_type" => "StripeUnsupportedGrantTypeError",
        "unsupported_response_type" => "StripeUnsupportedResponseTypeError",
        _ => STRIPE_OAUTH_ERROR,
    };
    stripe_error(class, raw)
}

pub fn invalid_json(error: &Error, request_id: JsValue) -> Error {
    let raw = JsObject::new()
        .with("message", "Invalid JSON received from the Stripe API")
        .with("exception", error_like(error))
        .with("requestId", request_id);
    stripe_error(STRIPE_API_ERROR, raw)
}

/// What the HTTP client of the SDK throws where `fetch` threw this error.
pub fn connection_detail(error: &Error) -> JsObject {
    if error.is("TimeoutError") {
        return JsObject::new().with("code", TIMEOUT_CODE).with("message", TIMEOUT_CODE);
    }
    error_like(error)
}

pub fn body_detail(error: &Error) -> JsObject {
    let exception = connection_detail(error);
    let code = exception.get("code").filter(|code| code.as_str().is_some()).cloned();
    let detail = JsObject::new().with("exception", exception);
    let detail = code.into_iter().fold(detail, |detail, code| detail.with("code", code));
    detail.with("message", "Failed to read the response body")
}

pub fn connection_error(detail: JsObject, retries: u32, request_id: Option<JsValue>) -> Error {
    let message = if detail.get("code").and_then(JsValue::as_str) == Some(TIMEOUT_CODE) {
        format!("Request aborted due to timeout being reached ({}ms)", TIMEOUT.as_millis())
    } else if retries > 0 {
        format!("An error occurred with our connection to Stripe. Request was retried {retries} times.")
    } else {
        "An error occurred with our connection to Stripe.".to_owned()
    };
    let raw = JsObject::new()
        .with("message", message)
        .with("detail", detail)
        .with("requestId", request_id.unwrap_or_default());
    stripe_error(STRIPE_CONNECTION_ERROR, raw)
}
