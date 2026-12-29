use component::{Ctx, Foreign, JsUrl, Result, component};
use js_compat::JsObject;

use super::oidc::{AuthorizationRedirect, ClientSlot, allows_http, assert_pkce, authorize, crossing};
use crate::env::AdminEnv;
use crate::openid::{AuthorizationChecks, Configuration, OpenidClient, TokenResponse, is_unauthorized};
use crate::utils::js::parse_url;

#[component]
pub struct AdminOidcRepository {
    ctx: Ctx,
    client: ClientSlot,
}

#[component]
impl AdminOidcRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx, client: ClientSlot::default() }
    }

    #[js(set)]
    pub fn set_config(&self, config: Configuration) {
        self.client.set(OpenidClient::new(self.ctx.clone(), config));
    }

    pub async fn on_module_init(&self) -> Result<()> {
        let env = AdminEnv::new(&self.ctx);
        let (id, secret) = (env.oidc_admin_client_id(), env.oidc_admin_client_secret());
        let (issuer, allows_http) = (env.oidc_admin_issuer(), allows_http(&self.ctx));
        let client = OpenidClient::discover(&self.ctx, &issuer, &id, Some(&secret), allows_http).await?;
        self.client.set(client.clone());
        assert_pkce(&client, env.oidc_admin_require_pkce())
    }

    pub async fn authorize(
        &self,
        #[js(optional)] code_challenge: Option<&str>,
        #[js(optional)] state: Option<&str>,
    ) -> Result<AuthorizationRedirect> {
        let env = AdminEnv::new(&self.ctx);
        let (redirect_uri, scope) = (env.oidc_admin_redirect_uri(), env.oidc_admin_scope());
        authorize(&self.ctx, &*self.client.get()?, &redirect_uri, &scope, code_challenge, state)
    }

    pub async fn callback(&self, url: JsUrl, expected_state: &str, pkce_code_verifier: &str) -> Result<TokenResponse> {
        let checks = AuthorizationChecks { expected_state, code_verifier: pkce_code_verifier, max_age: None };
        let tokens = self.client.get()?.grant_authorization_code(&parse_url(&url.0)?, checks).await?;
        Ok(tokens.into_response(&self.ctx))
    }

    /// The session cookie outlives the access token it carries, so a 401 means "log in again", not an outage.
    pub async fn fetch_user_info(&self, access_token: &str, sub: &str) -> Result<Option<JsObject>> {
        match self.client.get()?.fetch_user_info(access_token, sub).await {
            Err(error) if is_unauthorized(&error) => Ok(None),
            outcome => outcome.map(Some),
        }
    }

    pub fn logout(&self) -> Result<Option<Foreign<JsUrl>>> {
        let env = AdminEnv::new(&self.ctx);
        let (id, redirect_uri) = (env.oidc_admin_client_id(), env.oidc_admin_logout_redirect_uri());
        let url = self.client.get()?.configuration().end_session_url(&id, &redirect_uri)?;
        Ok(url.as_ref().map(crossing).map(Into::into))
    }
}
