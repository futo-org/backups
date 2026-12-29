use std::sync::{Arc, Mutex, PoisonError};

use component::{Ctx, Error, JsUrl, Maybe, Model, Promise, Result, component};
use js_compat::urls;
use js_compat::{JsObject, JsValue};

use crate::env::{ApiEnv, Env, NodeEnv};
use crate::openid::{
    AuthorizationChecks, DEVICE_CODE, DeviceAuthorization, OpenidClient, RESPONSE_BODY_ERROR, Tokens, code_challenge,
    random_token,
};
use crate::utils::js::parse_url;

#[derive(Clone, Debug, PartialEq, Model)]
pub struct AuthorizationRedirect {
    pub redirect_to: JsUrl,
    pub state: String,
    #[model(undefined)]
    pub code_verifier: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Model)]
pub struct TicketRedirect {
    pub redirect_to: JsUrl,
}

#[derive(Clone, Debug, PartialEq, Model)]
pub struct TicketAuthorization {
    #[model(undefined)]
    pub claims: Option<JsObject>,
    pub access_token: String,
}

#[derive(Clone, Debug, PartialEq, Model)]
#[model(tag = "status", rename_all = "snake_case")]
pub enum DeviceCodePollResult {
    Pending,
    SlowDown,
    Expired,
    Denied,
    Complete {
        #[model(undefined)]
        claims: Option<JsObject>,
    },
}

#[derive(Clone, Debug, Model)]
#[model(bridge)]
pub struct DeviceFlow {
    pub user_code: String,
    pub verification_uri: String,
    pub claims: Promise<Maybe<JsObject>>,
}

#[derive(Default)]
pub(super) struct ClientSlot(Mutex<Option<Arc<OpenidClient>>>);

impl ClientSlot {
    pub fn set(&self, client: OpenidClient) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(Arc::new(client));
    }

    pub fn get(&self) -> Result<Arc<OpenidClient>> {
        let client = self.0.lock().unwrap_or_else(PoisonError::into_inner).clone();
        client.ok_or_else(|| {
            const CODE: &str = "ERR_INVALID_ARG_TYPE";
            Error::type_error("\"config\" must be an instance of Configuration")
                .with_code(CODE)
                .with_field("code", CODE)
        })
    }
}

pub(super) fn allows_http(ctx: &Ctx) -> bool {
    Env::new(ctx).node_env() == NodeEnv::Development
}

pub(super) fn assert_pkce(client: &OpenidClient, is_required: bool) -> Result<()> {
    if is_required && !client.configuration().supports_pkce() {
        return Err(Error::plain("OIDC server does not support PKCE while OIDC_REQUIRE_PKCE is true!"));
    }
    Ok(())
}

pub(super) fn authorize(
    ctx: &Ctx,
    client: &OpenidClient,
    redirect_uri: &str,
    scope: &str,
    given_challenge: Option<&str>,
    state: Option<&str>,
) -> Result<AuthorizationRedirect> {
    let given_challenge = given_challenge.filter(|challenge| !challenge.is_empty());
    let code_verifier = given_challenge.is_none().then(|| random_token(ctx));
    let challenge = match (given_challenge, &code_verifier) {
        (Some(challenge), _) => challenge.to_owned(),
        (None, verifier) => code_challenge(verifier.as_deref().unwrap_or_default())?,
    };
    let state = state.map_or_else(|| random_token(ctx), str::to_owned);
    let redirect_to = client.authorization_url([
        ("redirect_uri", redirect_uri),
        ("scope", scope),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("state", &state),
    ])?;
    Ok(AuthorizationRedirect { redirect_to: crossing(&redirect_to), state, code_verifier })
}

pub(super) fn crossing(url: &urls::JsUrl) -> JsUrl {
    JsUrl(url.href().to_owned())
}

async fn resolve_claims(client: &OpenidClient, tokens: Tokens) -> Result<Option<JsObject>> {
    let has_text = |claims: &JsObject, name: &str| claims.get(name).is_some_and(|value| value.as_str().is_some());
    let Some(claims) = &tokens.claims else {
        return Ok(None);
    };
    if has_text(claims, "name") && has_text(claims, "email") {
        return Ok(tokens.claims);
    }
    let subject = claims.get("sub").and_then(JsValue::as_str).unwrap_or_default();
    let user_info = client.fetch_user_info(tokens.access_token(), subject).await?;
    let mut claims = claims.clone();
    claims.extend(user_info);
    Ok(Some(claims))
}

fn unfinished_poll(error: &Error) -> Option<DeviceCodePollResult> {
    if !error.is(RESPONSE_BODY_ERROR) {
        return None;
    }
    match error.fields().get("error")?.as_str()? {
        "authorization_pending" => Some(DeviceCodePollResult::Pending),
        "slow_down" => Some(DeviceCodePollResult::SlowDown),
        "expired_token" | "invalid_grant" => Some(DeviceCodePollResult::Expired),
        "access_denied" => Some(DeviceCodePollResult::Denied),
        _ => None,
    }
}

#[component]
pub struct OidcRepository {
    ctx: Ctx,
    client: ClientSlot,
    device_client: ClientSlot,
}

#[component]
impl OidcRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx, client: ClientSlot::default(), device_client: ClientSlot::default() }
    }

    pub async fn on_module_init(&self) -> Result<()> {
        let env = ApiEnv::new(&self.ctx);
        let (id, secret) = (env.oidc_client_id(), env.oidc_client_secret());
        let allows_http = allows_http(&self.ctx);
        let client = OpenidClient::discover(&self.ctx, &env.oidc_issuer(), &id, Some(&secret), allows_http).await?;
        self.client.set(client.clone());
        assert_pkce(&client, env.oidc_require_pkce())?;
        let (issuer, id) = (env.oidc_device_issuer(), env.oidc_device_client_id());
        self.device_client.set(OpenidClient::discover(&self.ctx, &issuer, &id, None, allows_http).await?);
        Ok(())
    }

    pub async fn authorize(
        &self,
        #[js(optional)] code_challenge: Option<&str>,
        #[js(optional)] state: Option<&str>,
    ) -> Result<AuthorizationRedirect> {
        let env = ApiEnv::new(&self.ctx);
        let (redirect_uri, scope) = (env.oidc_redirect_uri(), env.oidc_scope());
        authorize(&self.ctx, &*self.client.get()?, &redirect_uri, &scope, code_challenge, state)
    }

    pub async fn authorize_ticket(
        &self,
        oidc_state: &str,
        oidc_code_verifier: &str,
        login_hint: &str,
    ) -> Result<TicketRedirect> {
        let challenge = code_challenge(oidc_code_verifier)?;
        let redirect_to = self.client.get()?.authorization_url([
            ("redirect_uri", ApiEnv::new(&self.ctx).oidc_ticket_redirect_uri().as_str()),
            ("scope", "openid"),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", oidc_state),
            ("prompt", "login"),
            ("max_age", "0"),
            ("login_hint", login_hint),
        ])?;
        Ok(TicketRedirect { redirect_to: crossing(&redirect_to) })
    }

    pub async fn callback(
        &self,
        url: JsUrl,
        expected_state: &str,
        pkce_code_verifier: &str,
    ) -> Result<Option<JsObject>> {
        let client = self.client.get()?;
        let checks = AuthorizationChecks { expected_state, code_verifier: pkce_code_verifier, max_age: None };
        let tokens = client.grant_authorization_code(&parse_url(&url.0)?, checks).await?;
        resolve_claims(&client, tokens).await
    }

    pub async fn callback_ticket(
        &self,
        url: JsUrl,
        expected_state: &str,
        pkce_code_verifier: &str,
    ) -> Result<TicketAuthorization> {
        let max_age = Some(ApiEnv::new(&self.ctx).oidc_ticket_max_age());
        let checks = AuthorizationChecks { expected_state, code_verifier: pkce_code_verifier, max_age };
        let tokens = self.client.get()?.grant_authorization_code(&parse_url(&url.0)?, checks).await?;
        Ok(TicketAuthorization { access_token: tokens.access_token().to_owned(), claims: tokens.claims })
    }

    pub fn logout(&self) -> Result<Option<JsUrl>> {
        let env = ApiEnv::new(&self.ctx);
        let client = self.client.get()?;
        let url = client.configuration().end_session_url(&env.oidc_client_id(), &env.oidc_logout_redirect_uri())?;
        Ok(url.as_ref().map(crossing))
    }

    pub async fn revoke(&self, token: &str) -> Result<()> {
        self.client.get()?.revoke(token).await
    }

    pub async fn initiate_device_code(&self) -> Result<DeviceAuthorization> {
        let scope = ApiEnv::new(&self.ctx).oidc_scope();
        self.device_client.get()?.initiate_device_authorization(&scope).await
    }

    pub async fn poll_device_code(&self, device_code: &str) -> Result<DeviceCodePollResult> {
        let client = self.device_client.get()?;
        let tokens = match client.grant(DEVICE_CODE, [("device_code", device_code)]).await {
            Ok(tokens) => tokens,
            Err(error) => return unfinished_poll(&error).ok_or(error),
        };
        Ok(DeviceCodePollResult::Complete { claims: resolve_claims(&client, tokens).await? })
    }

    pub async fn device_flow(&self) -> Result<DeviceFlow> {
        let client = self.device_client.get()?;
        let authorization = client.initiate_device_authorization(&ApiEnv::new(&self.ctx).oidc_scope()).await?;
        let verification_uri = authorization.verification_uri_complete.as_ref();
        Ok(DeviceFlow {
            user_code: authorization.user_code.clone(),
            verification_uri: verification_uri.unwrap_or(&authorization.verification_uri).clone(),
            claims: Promise::spawn(&self.ctx, async move {
                let tokens = client.poll_device_authorization(&authorization).await?;
                resolve_claims(&client, tokens).await.map(Maybe::or_undefined)
            }),
        })
    }
}
