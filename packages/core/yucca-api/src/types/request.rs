use component::{Model, Result};
use http_server::server::find_cookie;
use js_compat::urls::JsUrl;

use crate::repositories::oidc::AuthorizationRedirect;
use crate::utils::js::{non_empty, parse_url};

#[derive(Clone, Debug, Default, Model)]
pub struct IncomingHeaders {
    #[model(optional)]
    pub authorization: Option<String>,
    #[model(optional)]
    pub cookie: Option<String>,
    #[model(optional, rename = "user-agent")]
    pub user_agent: Option<String>,
}

impl IncomingHeaders {
    pub fn cookie(&self, name: &str) -> Option<String> {
        find_cookie(self.cookie.as_deref()?, name)
    }

    pub fn filled_cookie(&self, name: &str) -> Option<String> {
        non_empty(self.cookie(name))
    }
}

#[derive(Clone, Debug, Model)]
pub struct CallbackRequest {
    pub original_url: String,
    pub headers: IncomingHeaders,
}

impl CallbackRequest {
    pub fn url_on(&self, redirect_uri: &str) -> Result<JsUrl> {
        parse_url(&format!("{}{}", parse_url(redirect_uri)?.origin(), self.original_url))
    }
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct LoginRedirect {
    pub redirect_to: String,
    pub state: String,
    #[model(undefined)]
    pub code_verifier: Option<String>,
}

impl From<AuthorizationRedirect> for LoginRedirect {
    fn from(AuthorizationRedirect { redirect_to, state, code_verifier }: AuthorizationRedirect) -> Self {
        Self { redirect_to: redirect_to.0, state, code_verifier }
    }
}
