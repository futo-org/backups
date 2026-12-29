//! openid-client 6.8.8 with the clients the repositories configure: a secret in the request body or none, no DPoP,
//! no encrypted tokens and no nonce.

mod challenges;
mod errors;
mod jwt;
mod polling;
mod response;
mod tokens;

use std::time::Duration;

use component::{AbortSignal, Ctx, Error, HttpRequest, Model, Result, foreign_type};
use js_compat::base64::encode_url;
use js_compat::urls::{JsUrl, UrlSearchParams};
use js_compat::{JsObject, JsValue};
use sha2::{Digest, Sha256};

use self::errors::{Code, client_error, detail, invalid_argument, processing, reworded};
use self::jwt::validate_user_info_token;
use self::response::{
    assert_number, assert_string, check_challenges, check_success, content_type, json_body, not_conform, property_name,
};
use crate::utils::js::{Answer, fetch, is_truthy, parse_float, parse_url, response_text};

pub use self::errors::{RESPONSE_BODY_ERROR, is_unauthorized};
pub use self::polling::DEVICE_CODE;
pub use self::tokens::{AuthorizationChecks, TokenResponse, Tokens};

const USER_AGENT: &str = "openid-client/v6.8.8";
const FORM: &str = "application/x-www-form-urlencoded;charset=UTF-8";
const JSON: &str = "application/json";
const TIMEOUT: Duration = Duration::from_secs(30);

pub fn random_token(ctx: &Ctx) -> String {
    let mut bytes = [0; 32];
    ctx.random.fill(&mut bytes);
    encode_url(bytes)
}

pub fn code_challenge(code_verifier: &str) -> Result<String> {
    assert_argument(code_verifier, "codeVerifier")?;
    Ok(encode_url(Sha256::digest(code_verifier)))
}

fn assert_argument(value: &str, name: &str) -> Result<()> {
    if value.is_empty() {
        return Err(invalid_argument(format!("{name} must not be empty"), "ERR_INVALID_ARG_VALUE"));
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub struct Configuration {
    server: JsObject,
    client_id: String,
    client_secret: Option<String>,
    is_multi_tenant: bool,
    allows_http: bool,
}

foreign_type!(Configuration);

impl Configuration {
    pub fn new(server: JsObject, client_id: &str, client_secret: Option<&str>) -> Result<Self> {
        if client_id.is_empty() {
            return Err(invalid_argument("\"clientId\" must be a non-empty string", "ERR_INVALID_ARG_TYPE"));
        }
        Ok(Self {
            server,
            client_id: client_id.to_owned(),
            client_secret: client_secret.filter(|secret| !secret.is_empty()).map(str::to_owned),
            is_multi_tenant: false,
            allows_http: false,
        })
    }

    pub fn metadata(&self, name: &str) -> Option<&JsValue> {
        self.server.get(name)
    }

    pub fn supports_pkce(&self) -> bool {
        let methods = self.metadata("code_challenge_methods_supported").and_then(JsValue::as_array);
        methods.is_some_and(|methods| methods.iter().any(|method| method.as_str() == Some("S256")))
    }

    pub fn end_session_url(&self, client_id: &str, redirect_uri: &str) -> Result<Option<JsUrl>> {
        let Some(endpoint) = self.metadata("end_session_endpoint").filter(|endpoint| is_truthy(Some(endpoint))) else {
            return Ok(None);
        };
        let mut url = parse_url(endpoint.as_str().unwrap_or_default())?;
        url.set_search_param("client_id", client_id);
        url.set_search_param("post_logout_redirect_uri", redirect_uri);
        Ok(Some(url))
    }

    fn client_id(&self) -> &str {
        &self.client_id
    }

    fn issuer(&self) -> &str {
        self.metadata("issuer").and_then(JsValue::as_str).unwrap_or_default()
    }

    /// Microsoft Entra ID names the tenant of the token in the issuer of a multi-tenant application.
    fn expected_issuer(&self, claims: &JsObject) -> String {
        if !self.is_multi_tenant {
            return self.issuer().to_owned();
        }
        let tenant = claims.get("tid").and_then(JsValue::as_str).unwrap_or("undefined");
        self.issuer().replacen("{tenantid}", tenant, 1)
    }

    fn endpoint(&self, name: &str) -> Result<JsUrl> {
        let endpoint = self.metadata(name);
        let url = endpoint.and_then(JsValue::as_str).and_then(|endpoint| JsUrl::parse(endpoint).ok());
        let url = url.ok_or_else(|| {
            let code = if endpoint.is_none() { Code::MissingServerMetadata } else { Code::InvalidServerMetadata };
            processing(format!("authorization server metadata does not contain a valid \"as.{name}\""), code)
                .with_cause(detail(JsObject::new().with("attribute", name)))
        })?;
        check_protocol(&url, self.allows_http)?;
        Ok(url)
    }

    fn authenticate(&self, form: &mut UrlSearchParams) {
        form.set("client_id", &self.client_id);
        if let Some(secret) = &self.client_secret {
            form.set("client_secret", secret);
        }
    }
}

fn check_protocol(url: &JsUrl, allows_http: bool) -> Result<()> {
    match url.protocol() {
        "https:" => Ok(()),
        "http:" if allows_http => Ok(()),
        _ if allows_http => Err(processing("only HTTP and HTTPS requests are allowed", Code::RequestProtocolForbidden)),
        _ => Err(processing("only requests to HTTPS are allowed", Code::HttpRequestForbidden)),
    }
}

/// openid-client sets the token on `Headers`, where the core gives all headers to `fetch`.
fn refused_token(error: Error) -> Error {
    match error.message().strip_prefix("Headers.append: ") {
        Some(reason) => Error::type_error(format!("Headers.set: {reason}")),
        None => error,
    }
}

fn get(url: &JsUrl, headers: Vec<(&str, String)>, signal: AbortSignal) -> HttpRequest {
    HttpRequest {
        method: "GET",
        url: url.href().to_owned(),
        headers: headers.into_iter().map(|(name, value)| (name.to_owned(), value)).collect(),
        body: None,
        signal: Some(signal),
        follow_redirects: false,
    }
}

#[derive(Clone, Debug, Model)]
#[model(rename_all = "snake_case")]
pub struct DeviceAuthorization {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    #[model(optional)]
    pub verification_uri_complete: Option<String>,
    pub expires_in: f64,
    #[model(optional)]
    pub interval: Option<f64>,
}

#[derive(Clone)]
pub struct OpenidClient {
    ctx: Ctx,
    configuration: Configuration,
}

impl OpenidClient {
    pub fn new(ctx: Ctx, configuration: Configuration) -> Self {
        Self { ctx, configuration }
    }

    pub async fn discover(
        ctx: &Ctx,
        issuer: &str,
        client_id: &str,
        client_secret: Option<&str>,
        allows_http: bool,
    ) -> Result<Self> {
        let issuer = parse_url(issuer)?;
        let is_document = issuer.href().contains("/.well-known/");
        if is_document {
            check_protocol(&issuer, allows_http)?;
        }
        let server = fetch_metadata(ctx, &issuer, is_document, allows_http).await.map_err(reworded)?;
        let is_multi_tenant = !is_document && has_foreign_issuer(&issuer, &server)?;
        let configuration = Configuration::new(server, client_id, client_secret)?;
        Ok(Self::new(ctx.clone(), Configuration { is_multi_tenant, allows_http, ..configuration }))
    }

    pub fn configuration(&self) -> &Configuration {
        &self.configuration
    }

    pub fn authorization_url<'a>(&self, parameters: impl IntoIterator<Item = (&'a str, &'a str)>) -> Result<JsUrl> {
        let mut url = self.configuration.endpoint("authorization_endpoint")?;
        for (name, value) in parameters {
            url.append_search_param(name, value);
        }
        url.append_search_param("client_id", &self.configuration.client_id);
        url.append_search_param("response_type", "code");
        Ok(url)
    }

    pub async fn fetch_user_info(&self, access_token: &str, subject: &str) -> Result<JsObject> {
        self.request_user_info(access_token, subject).await.map_err(reworded)
    }

    async fn request_user_info(&self, access_token: &str, subject: &str) -> Result<JsObject> {
        let url = self.configuration.endpoint("userinfo_endpoint")?;
        assert_argument(access_token, "\"accessToken\"")?;
        let headers = vec![
            ("accept", format!("{JSON}, application/jwt")),
            ("authorization", format!("Bearer {access_token}")),
            ("user-agent", USER_AGENT.to_owned()),
        ];
        let request = get(&url, headers, self.ctx.clock.timeout_signal(TIMEOUT));
        let answer = fetch(&self.ctx, request).await.map_err(refused_token)?;
        check_challenges(&answer.head)?;
        if answer.head.status != 200 {
            return Err(not_conform("UserInfo Endpoint", &answer.head));
        }
        let user_info = if content_type(&answer.head).as_deref() == Some("application/jwt") {
            let token = response_text(&answer.read().await?);
            validate_user_info_token(&token, &self.configuration, self.epoch_seconds())?
        } else {
            json_body(answer).await?
        };
        let actual = assert_string(user_info.get("sub"), &property_name("sub"))?;
        assert_argument(subject, "\"expectedSubject\"")?;
        if actual != subject {
            let message = "unexpected \"response\" body \"sub\" property value";
            return Err(processing(message, Code::JsonAttributeComparison));
        }
        Ok(user_info)
    }

    pub async fn revoke(&self, token: &str) -> Result<()> {
        let revoked = async {
            assert_argument(token, "\"token\"")?;
            let url = self.configuration.endpoint("revocation_endpoint")?;
            let form = UrlSearchParams::from_iter([("token", token)]);
            check_success(self.post(&url, None, form, self.timeout()).await?, "Revocation Endpoint").await.map(drop)
        };
        revoked.await.map_err(reworded)
    }

    pub async fn initiate_device_authorization(&self, scope: &str) -> Result<DeviceAuthorization> {
        self.request_device_authorization(scope).await.map_err(reworded)
    }

    async fn request_device_authorization(&self, scope: &str) -> Result<DeviceAuthorization> {
        let url = self.configuration.endpoint("device_authorization_endpoint")?;
        let form = UrlSearchParams::from_iter([("scope", scope)]);
        let answer = self.post(&url, Some(JSON), form, self.timeout()).await?;
        let body = json_body(check_success(answer, "Device Authorization Endpoint").await?).await?;
        let text = |name: &str| assert_string(body.get(name), &property_name(name)).map(str::to_owned);
        let (device_code, user_code, verification_uri) =
            (text("device_code")?, text("user_code")?, text("verification_uri")?);
        let expires_in = parse_float(body.get("expires_in"));
        assert_number(Some(expires_in), true, &property_name("expires_in"))?;
        let verification_uri_complete =
            body.contains_key("verification_uri_complete").then(|| text("verification_uri_complete")).transpose()?;
        let interval = body.get("interval").map(JsValue::as_f64);
        if let Some(interval) = interval {
            assert_number(interval, false, &property_name("interval"))?;
        }
        Ok(DeviceAuthorization {
            device_code,
            user_code,
            verification_uri,
            verification_uri_complete,
            expires_in,
            interval: interval.flatten(),
        })
    }

    async fn post(
        &self,
        url: &JsUrl,
        accept: Option<&str>,
        mut form: UrlSearchParams,
        signal: AbortSignal,
    ) -> Result<Answer> {
        self.configuration.authenticate(&mut form);
        let accept = accept.map(|accept| ("accept", accept));
        let headers = accept.into_iter().chain([("content-type", FORM), ("user-agent", USER_AGENT)]);
        let request = HttpRequest {
            method: "POST",
            url: url.href().to_owned(),
            headers: headers.map(|(name, value)| (name.to_owned(), value.to_owned())).collect(),
            body: Some(form.to_string().into()),
            signal: Some(signal),
            follow_redirects: false,
        };
        fetch(&self.ctx, request).await
    }

    fn timeout(&self) -> AbortSignal {
        self.ctx.clock.timeout_signal(TIMEOUT)
    }

    fn epoch_seconds(&self) -> f64 {
        (self.ctx.now().millis() as f64 / 1000.0).floor()
    }
}

async fn fetch_metadata(ctx: &Ctx, issuer: &JsUrl, is_document: bool, allows_http: bool) -> Result<JsObject> {
    check_protocol(issuer, allows_http)?;
    let mut url = issuer.clone();
    if !is_document {
        let path = format!("{}/.well-known/openid-configuration", issuer.pathname());
        url.set_pathname(&path.replacen("//", "/", 1));
    }
    let headers = vec![("accept", JSON.to_owned()), ("user-agent", USER_AGENT.to_owned())];
    let answer = fetch(ctx, get(&url, headers, ctx.clock.timeout_signal(TIMEOUT))).await?;
    if answer.head.status != 200 {
        return Err(not_conform("Authorization Server Metadata", &answer.head));
    }
    let server = json_body(answer).await?;
    assert_string(server.get("issuer"), &property_name("issuer"))?;
    Ok(server)
}

/// Whether the server is Microsoft Entra ID, which may name another issuer than the one it was asked for.
fn has_foreign_issuer(issuer: &JsUrl, server: &JsObject) -> Result<bool> {
    let discovered = parse_url(server.get("issuer").and_then(JsValue::as_str).unwrap_or_default())?;
    if discovered.href() == issuer.href() || issuer.hostname().ends_with(".b2clogin.com") {
        return Ok(false);
    }
    if issuer.origin() == "https://login.microsoftonline.com" {
        return Ok(true);
    }
    Err(mismatched_issuer(issuer, server))
}

fn mismatched_issuer(issuer: &JsUrl, server: &JsObject) -> Error {
    let cause =
        JsObject::new().with("expected", issuer.href()).with("body", server.clone()).with("attribute", "issuer");
    client_error(
        "discovered metadata issuer does not match the expected issuer",
        Some(Code::JsonAttributeComparison.as_str()),
        detail(cause),
    )
}
