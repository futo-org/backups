use component::{Result, js_function};
use http_server::schema::{Schema, coerce_boolean, coerce_number, object, string, url};
use js_compat::{JsObject, JsValue};

use super::{duration, href, jwt_keys_schema, parse_all, setting};

setting::variables! {
    AdminEnv {
        yucca_admin_api_port: f64 = "YUCCA_ADMIN_API_PORT",
        jwt_private_key: Option<String> = "JWT_PRIVATE_KEY",
        jwt_hybrid_private_key: Option<String> = "JWT_HYBRID_PRIVATE_KEY",
        jwt_expires_in: String = "JWT_EXPIRES_IN",
        restic_jwt_private_key: Option<String> = "RESTIC_JWT_PRIVATE_KEY",
        restic_jwt_hybrid_private_key: Option<String> = "RESTIC_JWT_HYBRID_PRIVATE_KEY",
        restic_jwt_expires_in: String = "RESTIC_JWT_EXPIRES_IN",
        futo_backups_bot_url: String = "FUTO_BACKUPS_BOT_URL",
        columbo_url: String = "COLUMBO_URL",
        internal_secret: String = "INTERNAL_SECRET",
        clerk_secret_key: Option<String> = "CLERK_SECRET_KEY",
        oidc_admin_issuer: String = "OIDC_ADMIN_ISSUER",
        oidc_admin_client_id: String = "OIDC_ADMIN_CLIENT_ID",
        oidc_admin_client_secret: String = "OIDC_ADMIN_CLIENT_SECRET",
        oidc_admin_allow_insecure: bool = "OIDC_ADMIN_ALLOW_INSECURE",
        oidc_admin_require_pkce: bool = "OIDC_ADMIN_REQUIRE_PKCE",
        oidc_admin_redirect_uri: String = "OIDC_ADMIN_REDIRECT_URI",
        oidc_admin_logout_redirect_uri: String = "OIDC_ADMIN_LOGOUT_REDIRECT_URI",
        oidc_admin_scope: String = "OIDC_ADMIN_SCOPE",
    }
}

pub(super) fn schemas() -> [Schema; 2] {
    let settings = object([
        ("YUCCA_ADMIN_API_PORT", coerce_number().min(1000)),
        ("JWT_EXPIRES_IN", duration("24h")),
        ("RESTIC_JWT_PRIVATE_KEY", string().optional()),
        ("RESTIC_JWT_HYBRID_PRIVATE_KEY", string().optional()),
        ("RESTIC_JWT_EXPIRES_IN", duration("1d")),
        ("FUTO_BACKUPS_BOT_URL", string().default("")),
        ("COLUMBO_URL", string().default("")),
        ("INTERNAL_SECRET", string().default("")),
        ("CLERK_SECRET_KEY", string().starts_with("sk_").optional()),
        ("OIDC_ADMIN_ISSUER", url().transform(href)),
        ("OIDC_ADMIN_CLIENT_ID", string()),
        ("OIDC_ADMIN_CLIENT_SECRET", string()),
        ("OIDC_ADMIN_ALLOW_INSECURE", coerce_boolean().default(false)),
        ("OIDC_ADMIN_REQUIRE_PKCE", coerce_boolean().default(true)),
        ("OIDC_ADMIN_REDIRECT_URI", string()),
        ("OIDC_ADMIN_LOGOUT_REDIRECT_URI", string()),
        ("OIDC_ADMIN_SCOPE", string().default("openid profile email")),
    ]);
    [settings, jwt_keys_schema()]
}

#[js_function]
pub fn parse_admin_env(input: &JsValue) -> Result<JsObject> {
    parse_all(&schemas(), input)
}
