pub mod admin;
pub mod api;

use http_server::server::Request;
use js_compat::JsValue;

/// `@Param(name)`
pub fn param<'a>(request: &'a Request, name: &str) -> &'a str {
    request.params.get(name).and_then(JsValue::as_str).unwrap_or_default()
}
