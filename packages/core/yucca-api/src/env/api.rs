use component::{Result, js_function};
use http_server::schema::{Schema, coerce_boolean, coerce_number, literal, object, string, url};
use js_compat::{JsObject, JsValue};

use super::{duration, href, jwt_keys_schema, millis_per, parse_all, setting};

setting::variables! {
    ApiEnv {
        yucca_api_port: f64 = "YUCCA_API_PORT",
        jwt_private_key: Option<String> = "JWT_PRIVATE_KEY",
        jwt_hybrid_private_key: Option<String> = "JWT_HYBRID_PRIVATE_KEY",
        jwt_expires_in: String = "JWT_EXPIRES_IN",
        api_token_cache_ttl_ms: f64 = "API_TOKEN_CACHE_TTL",
        internal_secret: String = "INTERNAL_SECRET",
        support_logs_url: String = "SUPPORT_LOGS_URL",
        oidc_issuer: String = "OIDC_ISSUER",
        oidc_client_id: String = "OIDC_CLIENT_ID",
        oidc_client_secret: String = "OIDC_CLIENT_SECRET",
        oidc_allow_insecure: bool = "OIDC_ALLOW_INSECURE",
        oidc_require_pkce: bool = "OIDC_REQUIRE_PKCE",
        oidc_redirect_uri: String = "OIDC_REDIRECT_URI",
        oidc_logout_redirect_uri: String = "OIDC_LOGOUT_REDIRECT_URI",
        oidc_ticket_redirect_uri: String = "OIDC_TICKET_REDIRECT_URI",
        oidc_ticket_max_age: f64 = "OIDC_TICKET_MAX_AGE",
        oidc_scope: String = "OIDC_SCOPE",
        oidc_device_issuer: String = "OIDC_DEVICE_ISSUER",
        oidc_device_client_id: String = "OIDC_DEVICE_CLIENT_ID",
        oidc_device_allow_insecure: bool = "OIDC_DEVICE_ALLOW_INSECURE",
        oidc_device_scope: String = "OIDC_DEVICE_SCOPE",
        ticket_ttl_ms: f64 = "TICKET_TTL",
        api_root: String = "API_ROOT",
        resend_webhook_secret: String = "RESEND_WEBHOOK_SECRET",
    }
}

pub(super) fn schemas() -> [Schema; 2] {
    let settings = object([
        ("YUCCA_API_PORT", coerce_number().min(1000)),
        ("JWT_EXPIRES_IN", duration("1d")),
        ("API_TOKEN_CACHE_TTL", coerce_number().default(30.0).transform(millis_per(1000.0))),
        ("INTERNAL_SECRET", string().default("")),
        ("SUPPORT_LOGS_URL", url().or(literal("")).default("")),
        ("OIDC_ISSUER", url().transform(href)),
        ("OIDC_CLIENT_ID", string()),
        ("OIDC_CLIENT_SECRET", string()),
        ("OIDC_ALLOW_INSECURE", coerce_boolean().default(false)),
        ("OIDC_REQUIRE_PKCE", coerce_boolean().default(true)),
        ("OIDC_REDIRECT_URI", string()),
        ("OIDC_LOGOUT_REDIRECT_URI", string()),
        ("OIDC_TICKET_REDIRECT_URI", string()),
        ("OIDC_TICKET_MAX_AGE", coerce_number().default(300.0)),
        ("OIDC_SCOPE", string().default("openid profile email")),
        ("OIDC_DEVICE_ISSUER", url().transform(href)),
        ("OIDC_DEVICE_CLIENT_ID", string()),
        ("OIDC_DEVICE_ALLOW_INSECURE", coerce_boolean().default(false)),
        ("OIDC_DEVICE_SCOPE", string().default("openid profile email")),
        ("TICKET_TTL", coerce_number().default(600.0).transform(millis_per(1000.0))),
        ("API_ROOT", string().default("http://localhost:3020/api")),
        ("RESEND_WEBHOOK_SECRET", string().default("")),
    ]);
    [settings, jwt_keys_schema()]
}

#[js_function]
pub fn parse_api_env(input: &JsValue) -> Result<JsObject> {
    parse_all(&schemas(), input)
}
