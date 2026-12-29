use std::sync::Arc;

use component::{Error, Result};
use http::header::{AUTHORIZATION, COOKIE, USER_AGENT};
use http_server::server::Request;

use crate::app::{Access, Authentication};
use crate::dto::api::auth::AuthDto;
use crate::services::api::auth::AuthService;
use crate::types::request::IncomingHeaders;
use crate::utils::api_token::has_scope;
use crate::utils::js::is_truthy;
use crate::utils::request::request_ip;

pub struct AuthGuard {
    service: AuthService,
}

/// `@Auth()`
pub fn auth(request: &Request) -> Result<&AuthDto> {
    optional_auth(request).ok_or_else(|| Error::type_error("Cannot read properties of undefined (reading 'id')"))
}

pub fn optional_auth(request: &Request) -> Option<&AuthDto> {
    request.extensions.get::<Arc<AuthDto>>().map(Arc::as_ref)
}

pub fn incoming_headers(request: &Request) -> IncomingHeaders {
    let text = |name| request.header(name).map(std::borrow::Cow::into_owned);
    IncomingHeaders { authorization: text(&AUTHORIZATION), cookie: text(&COOKIE), user_agent: text(&USER_AGENT) }
}

impl AuthGuard {
    pub fn new(service: AuthService) -> Self {
        Self { service }
    }

    pub async fn can_activate(&self, access: &Access, request: &mut Request) -> Result<()> {
        if access.authentication == Authentication::None {
            return Ok(());
        }
        let is_optional = access.authentication == Authentication::Optional;
        let headers = incoming_headers(request);
        let auth = match self.service.authenticate(&headers, Some(&request_ip(request))).await {
            Ok(auth) => auth.into_inner(),
            Err(error) if is_optional && error.is_instance_of("UnauthorizedException") => return Ok(()),
            Err(error) => return Err(error),
        };
        request.extensions.insert(auth.clone());
        check_scope(&auth, access)?;
        check_feature(&auth, access)
    }
}

fn check_scope(auth: &AuthDto, access: &Access) -> Result<()> {
    let Some(granted) = &auth.scopes else { return Ok(()) };
    let required =
        access.scope.ok_or_else(|| Error::forbidden("API tokens cannot access this endpoint; sign in instead"))?;
    if has_scope(granted, required) {
        return Ok(());
    }
    Err(Error::forbidden(format!("API token is missing the '{}' scope", required.as_str())))
}

fn check_feature(auth: &AuthDto, access: &Access) -> Result<()> {
    match access.feature {
        Some(feature) if !is_truthy(auth.features.get(feature.key)) => {
            Err(Error::forbidden(format!("Feature '{}' is not enabled for this account", feature.key)))
        }
        _ => Ok(()),
    }
}
