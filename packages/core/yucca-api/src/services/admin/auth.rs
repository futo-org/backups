use backups_shared::jwt::{JwtDuration, JwtRepository, JwtSignOptions, JwtVerifyOptions};
use component::{Ctx, Error, Foreign, JsUrl, Model, Result, component};
use js_compat::{JsObject, JsValue, base64, cookie, to_number, urls};
use sha2::{Digest, Sha256};
use telemetry::WideContextRepository;

use crate::dto::auth::{AuthDto, CliTokenResponseDto};
use crate::enums::{AdminCookieName, JwtAudience};
use crate::env::AdminEnv;
use crate::repositories::admin_oidc::AdminOidcRepository;
use crate::repositories::oidc::AuthorizationRedirect;
use crate::utils::js::{date, parse_url};

const CLI_CODE_LIFETIME: &str = "60s";

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct CredentialHeaders {
    #[model(optional)]
    pub authorization: Option<String>,
    #[model(optional)]
    pub cookie: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct CallbackRequest {
    pub original_url: String,
    pub headers: CredentialHeaders,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct LoginRedirect {
    pub redirect_to: String,
    pub state: String,
    #[model(undefined)]
    pub code_verifier: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct LoggedIn {
    pub redirect_to: String,
    pub sub: String,
    pub access_token: String,
}

/// The loopback parameters of the CLI on `/auth/cli/login`, which the `CliLogin` cookie carries through the OIDC login.
#[derive(Clone, Debug, Model, PartialEq)]
pub struct CliLoginParams {
    pub port: f64,
    pub state: String,
    pub code_challenge: String,
}

fn bearer(authorization: &str) -> Option<&str> {
    const SCHEME: &str = "Bearer ";
    const LINE_ENDS: [char; 4] = ['\n', '\r', '\u{2028}', '\u{2029}'];
    let scheme = authorization.get(..SCHEME.len())?;
    let token = &authorization[SCHEME.len()..];
    (scheme.eq_ignore_ascii_case(SCHEME) && !token.is_empty() && !token.contains(LINE_ENDS)).then_some(token)
}

/// The CLI makes these up. They are written into the loopback redirect as they are.
fn url_safe(text: Option<&str>) -> Option<&str> {
    let is_allowed = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-';
    text.filter(|text| (16..=128).contains(&text.len()) && text.bytes().all(is_allowed))
}

fn text(object: &JsObject, name: &str) -> Option<String> {
    object.get(name).and_then(JsValue::as_str).filter(|text| !text.is_empty()).map(str::to_owned)
}

fn subject(claims: &JsObject) -> String {
    claims.get("sub").and_then(JsValue::as_str).unwrap_or_default().to_owned()
}

fn for_audience(audience: JwtAudience) -> JwtVerifyOptions {
    JwtVerifyOptions { audience: Some(audience.as_str().into()), subject: None }
}

fn signed_for(audience: JwtAudience, expires_in: Option<JwtDuration>) -> JwtSignOptions {
    JwtSignOptions { audience: Some(audience.as_str().into()), subject: None, expires_in }
}

#[component]
pub struct AuthService {
    ctx: Ctx,
    oidc: AdminOidcRepository,
    jwt: JwtRepository,
    wide_context: WideContextRepository,
}

#[component]
impl AuthService {
    pub fn new(ctx: Ctx, oidc: AdminOidcRepository, jwt: JwtRepository, wide_context: WideContextRepository) -> Self {
        Self { ctx, oidc, jwt, wide_context }
    }

    pub async fn authenticate(&self, headers: &CredentialHeaders) -> Result<AuthDto> {
        if let Some(token) = headers.authorization.as_deref().and_then(bearer) {
            return self.authenticate_cli(token);
        }

        let mut cookies = cookie::parse(headers.cookie.as_deref().unwrap_or_default());
        let mut required = |name: AdminCookieName| {
            let value = cookies.swap_remove(name.as_str()).filter(|value| !value.is_empty());
            value.ok_or_else(|| Error::unauthorized_with(format!("Missing {} cookie", name.as_str())))
        };
        let sub = required(AdminCookieName::Sub)?;
        let access_token = required(AdminCookieName::AccessToken)?;

        let Some(user_info) = self.oidc.fetch_user_info(&access_token, &sub).await? else {
            return Err(Error::unauthorized_with("Missing user info"));
        };
        self.wide_context.assign_context(JsObject::new().with("userInfo", user_info.clone()));
        Ok(AuthDto { sub: subject(&user_info), email: text(&user_info, "email"), name: text(&user_info, "name") })
    }

    pub fn logout(&self) -> Result<Option<Foreign<JsUrl>>> {
        self.oidc.logout()
    }

    pub async fn oidc_authorize(
        &self,
        #[js(optional)] code_challenge: Option<&str>,
        #[js(optional)] state: Option<&str>,
    ) -> Result<LoginRedirect> {
        let AuthorizationRedirect { redirect_to, state, code_verifier } =
            self.oidc.authorize(code_challenge, state).await?;
        Ok(LoginRedirect { redirect_to: redirect_to.0, state, code_verifier })
    }

    pub async fn oidc_callback(&self, request: CallbackRequest) -> Result<LoggedIn> {
        let redirect_uri = parse_url(&AdminEnv::new(&self.ctx).oidc_admin_redirect_uri())?;
        let url: urls::JsUrl = parse_url(&format!("{}{}", redirect_uri.origin(), request.original_url))?;

        let parameters = url.search_params();
        if parameters.has("error") {
            let description = parameters.get("error_description").unwrap_or("true");
            return Err(Error::internal_server_error(format!("OIDC error: {description}")));
        }

        let mut cookies = cookie::parse(request.headers.cookie.as_deref().unwrap_or_default());
        let mut required = |name: AdminCookieName, missing: &str| {
            let value = cookies.swap_remove(name.as_str()).filter(|value| !value.is_empty());
            value.ok_or_else(|| Error::internal_server_error(missing))
        };
        let expected_state = required(AdminCookieName::OidcState, "missing expectedState")?;
        let code_verifier = required(AdminCookieName::OidcCodeVerifier, "missing codeVerifier")?;

        let response = self.oidc.callback(JsUrl(url.href().into()), &expected_state, &code_verifier).await?;
        let Some(claims) = response.claims.call(())?.value() else {
            return Err(Error::internal_server_error("no id token received"));
        };
        let sub = subject(&claims);
        self.wide_context.assign_context(JsObject::new().with("claims", claims));
        Ok(LoggedIn { redirect_to: "/".into(), sub, access_token: response.access_token })
    }

    fn authenticate_cli(&self, token: &str) -> Result<AuthDto> {
        let invalid = |_| Error::unauthorized_with("Invalid CLI session token");
        let payload = self.jwt.verify(token, for_audience(JwtAudience::Cli)).map_err(invalid)?;
        let sub = subject(&payload);
        self.wide_context.assign_context(JsObject::new().with("cliSub", sub.as_str()));
        Ok(AuthDto { sub, email: None, name: None })
    }

    pub fn parse_cli_login_params(
        &self,
        #[js(optional)] port: Option<&str>,
        #[js(optional)] state: Option<&str>,
        #[js(optional)] code_challenge: Option<&str>,
    ) -> Result<CliLoginParams> {
        let port = port.map_or(f64::NAN, to_number);
        if port.fract() != 0.0 || !(1024.0..=65_535.0).contains(&port) {
            return Err(Error::bad_request("port must be an integer in [1024, 65535]"));
        }
        let Some(state) = url_safe(state) else {
            return Err(Error::bad_request("state must be 16-128 URL-safe base64 characters"));
        };
        let Some(code_challenge) = url_safe(code_challenge) else {
            return Err(Error::bad_request("code_challenge must be 16-128 URL-safe base64 characters"));
        };
        Ok(CliLoginParams { port, state: state.into(), code_challenge: code_challenge.into() })
    }

    /// The code is a JWT that names the challenge of the CLI. Nothing on the server limits it to one use: it is
    /// worthless without the verifier, which never leaves the CLI.
    pub fn mint_cli_code(&self, sub: &str, code_challenge: &str) -> Result<String> {
        let lifetime = JwtDuration::Text(CLI_CODE_LIFETIME.into());
        let payload = JsObject::new().with("sub", sub).with("cnf", code_challenge);
        self.jwt.sign(payload, signed_for(JwtAudience::CliCode, Some(lifetime)))
    }

    pub fn cli_token(&self, code: &str, code_verifier: &str) -> Result<CliTokenResponseDto> {
        let invalid = |_| Error::unauthorized_with("Invalid or expired CLI login code");
        let payload = self.jwt.verify(code, for_audience(JwtAudience::CliCode)).map_err(invalid)?;

        let challenge = base64::encode_url(Sha256::digest(code_verifier));
        if payload.get("cnf").and_then(JsValue::as_str) != Some(&challenge) {
            return Err(Error::unauthorized_with("code_verifier does not match code_challenge"));
        }

        let sub = subject(&payload);
        let claims = JsObject::new().with("sub", sub.as_str());
        let access_token = self.jwt.sign(claims, signed_for(JwtAudience::Cli, None))?;
        let expiry = self.jwt.decode(&access_token)?.get("exp").and_then(JsValue::as_f64).unwrap_or(f64::NAN);

        self.wide_context.assign_context(JsObject::new().with("cliSub", sub.as_str()));
        Ok(CliTokenResponseDto { access_token, expires_at: date(expiry * 1000.0)?.to_iso_string(), sub })
    }
}
