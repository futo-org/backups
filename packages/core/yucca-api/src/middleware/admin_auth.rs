use component::{Error, Result};
use http_server::server::Request;

use super::auth::incoming_headers;
use crate::app::{Access, Authentication};
use crate::dto::auth::AuthDto;
use crate::services::admin::auth::AuthService;

pub struct AuthGuard {
    service: AuthService,
}

/// `@Auth()`
pub fn auth(request: &Request) -> Result<&AuthDto> {
    let auth = request.extensions.get::<AuthDto>();
    auth.ok_or_else(|| Error::type_error("Cannot read properties of undefined (reading 'sub')"))
}

impl AuthGuard {
    pub fn new(service: AuthService) -> Self {
        Self { service }
    }

    pub async fn can_activate(&self, access: &Access, request: &mut Request) -> Result<()> {
        if access.authentication != Authentication::None {
            let auth = self.service.authenticate(&incoming_headers(request)).await?;
            request.extensions.insert(auth);
        }
        Ok(())
    }
}
