use component::{Error, Result, js_function};

use crate::dto::api::auth::AuthDto;
use crate::enums::ApiTokenScope;

fn grants(scope: &str, required: ApiTokenScope) -> bool {
    let required = required.as_str();
    let writes = |resource: &str| scope.strip_suffix(":write") == Some(resource);
    scope == required || required.strip_suffix(":read").is_some_and(writes)
}

#[js_function]
pub fn has_scope(granted: &[String], required: ApiTokenScope) -> bool {
    granted.iter().any(|scope| grants(scope, required))
}

#[js_function]
pub fn normalize_scopes(scopes: &[ApiTokenScope]) -> Vec<ApiTokenScope> {
    ApiTokenScope::VALUES.iter().filter(|scope| scopes.contains(scope)).copied().collect()
}

#[js_function]
pub fn require_session(auth: &AuthDto) -> Result<&str> {
    match auth.session_id.as_deref() {
        Some(session_id) if !session_id.is_empty() => Ok(session_id),
        _ => Err(Error::forbidden("Sign in to do this; an API token cannot")),
    }
}
