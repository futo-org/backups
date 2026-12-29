use component::{AbortSignal, Ctx, Maybe, Model, Result, SyncCallback};
use js_compat::urls::{JsUrl, UrlSearchParams};
use js_compat::utf16::to_lower_case;
use js_compat::{JsObject, JsValue};

use super::errors::{Code, authorization_response_error, invalid_argument, processing, reworded, unsupported};
use super::jwt::{check_absent_nonce, check_max_age, validate_id_token};
use super::response::{assert_number, assert_string, check_success, json_body, number_complaint, property_name};
use super::{JSON, OpenidClient, assert_argument};
use crate::utils::js::{Answer, is_truthy, parse_float};

#[derive(Clone, Copy)]
pub struct AuthorizationChecks<'a> {
    pub expected_state: &'a str,
    pub code_verifier: &'a str,
    pub max_age: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tokens {
    pub body: JsObject,
    pub claims: Option<JsObject>,
}

impl Tokens {
    pub fn access_token(&self) -> &str {
        self.body.get("access_token").and_then(JsValue::as_str).unwrap_or_default()
    }

    pub fn into_response(self, ctx: &Ctx) -> TokenResponse {
        let text = |name: &str| self.body.get(name).and_then(JsValue::as_str).map(str::to_owned);
        let expires_in = self.body.get("expires_in").and_then(JsValue::as_f64);
        TokenResponse {
            access_token: text("access_token").unwrap_or_default(),
            token_type: text("token_type").unwrap_or_default(),
            expires_in,
            refresh_token: text("refresh_token"),
            scope: text("scope"),
            id_token: text("id_token"),
            claims: SyncCallback::new(move |()| Ok(Maybe::or_undefined(self.claims.clone()))),
            remaining_seconds: Some(remaining_seconds(ctx, expires_in)),
        }
    }
}

fn remaining_seconds(ctx: &Ctx, expires_in: Option<f64>) -> SyncCallback<(), Maybe<f64>> {
    let expiry = expires_in.map(|expires_in| ctx.now().millis() as f64 + expires_in * 1000.0);
    let ctx = ctx.clone();
    SyncCallback::new(move |()| {
        let remaining = |expiry: f64| ((expiry - ctx.now().millis() as f64) / 1000.0).floor().max(0.0);
        Ok(Maybe::or_undefined(expiry.map(remaining)))
    })
}

/// The answer of the token endpoint, with the helpers openid-client adds to it.
#[derive(Clone, Debug, Model)]
#[model(rename_all = "snake_case", bridge)]
pub struct TokenResponse {
    pub access_token: String,
    pub token_type: String,
    #[model(optional)]
    pub expires_in: Option<f64>,
    #[model(optional)]
    pub refresh_token: Option<String>,
    #[model(optional)]
    pub scope: Option<String>,
    #[model(optional)]
    pub id_token: Option<String>,
    pub claims: SyncCallback<(), Maybe<JsObject>>,
    /// The seconds the access token still has, now rather than when it was issued.
    #[model(rename = "expiresIn", optional)]
    pub remaining_seconds: Option<SyncCallback<(), Maybe<f64>>>,
}

impl OpenidClient {
    pub async fn grant_authorization_code(&self, url: &JsUrl, checks: AuthorizationChecks<'_>) -> Result<Tokens> {
        self.exchange_authorization_code(url, checks).await.map_err(reworded)
    }

    async fn exchange_authorization_code(&self, url: &JsUrl, checks: AuthorizationChecks<'_>) -> Result<Tokens> {
        let parameters = url.search_params();
        self.validate_authorization_response(&parameters, checks.expected_state)?;
        let code = only(&parameters, "code")?.filter(|code| !code.is_empty());
        let code =
            code.ok_or_else(|| processing("no authorization code in \"callbackParameters\"", Code::InvalidResponse))?;
        let mut redirect_uri = url.clone();
        redirect_uri.set_search("");
        redirect_uri.set_hash("");
        let mut form = UrlSearchParams::from_iter([("redirect_uri", redirect_uri.href()), ("code", code)]);
        if !checks.code_verifier.is_empty() {
            form.set("code_verifier", checks.code_verifier);
        }
        let response = self.request_tokens("authorization_code", form).await?;
        if let Some(max_age) = checks.max_age {
            assert_max_age(max_age)?;
        }
        let tokens = self.read_tokens(response, checks.max_age.is_some()).await?;
        if let Some(max_age) = checks.max_age {
            assert_string(tokens.body.get("id_token"), &property_name("id_token"))?;
            let claims = tokens.claims.as_ref();
            claims.map_or(Ok(()), |claims| check_max_age(claims, max_age, self.epoch_seconds()))?;
        }
        tokens.claims.as_ref().map_or(Ok(()), check_absent_nonce)?;
        Ok(tokens)
    }

    fn validate_authorization_response(&self, parameters: &UrlSearchParams, expected_state: &str) -> Result<()> {
        let invalid = |message: &str| Err(processing(message, Code::InvalidResponse));
        if only(parameters, "response")?.is_some_and(|response| !response.is_empty()) {
            return invalid(
                "\"parameters\" contains a JARM response, use validateJwtAuthResponse() instead of validateAuthResponse()",
            );
        }
        let issuer = only(parameters, "iss")?.filter(|issuer| !issuer.is_empty());
        let state = only(parameters, "state")?;
        let must_name_issuer = self.configuration.metadata("authorization_response_iss_parameter_supported");
        if issuer.is_none() && is_truthy(must_name_issuer) {
            return invalid("response parameter \"iss\" (issuer) missing");
        }
        if issuer.is_some_and(|issuer| issuer != self.configuration.issuer()) {
            return invalid("unexpected \"iss\" (issuer) response parameter value");
        }
        assert_argument(expected_state, "\"expectedState\" argument")?;
        match state {
            Some(state) if state == expected_state => {}
            Some(_) => return invalid("unexpected \"state\" response parameter value"),
            None => return invalid("response parameter \"state\" missing"),
        }
        if only(parameters, "error")?.is_some_and(|error| !error.is_empty()) {
            return Err(authorization_response_error(parameters));
        }
        if only(parameters, "id_token")?.or(only(parameters, "token")?).is_some() {
            return Err(unsupported("implicit and hybrid flows are not supported"));
        }
        Ok(())
    }

    pub async fn grant<'a>(
        &self,
        grant_type: &str,
        parameters: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) -> Result<Tokens> {
        let form = UrlSearchParams::from_iter(parameters);
        let tokens = async { self.read_tokens(self.request_tokens(grant_type, form).await?, false).await };
        tokens.await.map_err(reworded)
    }

    async fn request_tokens(&self, grant_type: &str, form: UrlSearchParams) -> Result<Answer> {
        self.request_tokens_until(grant_type, form, self.timeout()).await
    }

    pub(super) async fn request_tokens_until(
        &self,
        grant_type: &str,
        mut form: UrlSearchParams,
        signal: AbortSignal,
    ) -> Result<Answer> {
        let url = self.configuration.endpoint("token_endpoint")?;
        form.set("grant_type", grant_type);
        self.post(&url, Some(JSON), form, signal).await
    }

    pub(super) async fn read_tokens(&self, answer: Answer, requires_auth_time: bool) -> Result<Tokens> {
        let mut body = json_body(check_success(answer, "Token Endpoint").await?).await?;
        let text = |name: &str| assert_string(body.get(name), &property_name(name)).map(str::to_owned);
        text("access_token")?;
        let token_type = to_lower_case(&text("token_type")?);
        body.insert("token_type", token_type.as_str());
        if body.contains_key("expires_in") {
            let expires_in = parse_float(body.get("expires_in"));
            assert_number(Some(expires_in), true, &property_name("expires_in"))?;
            body.insert("expires_in", expires_in);
        }
        if body.contains_key("refresh_token") {
            assert_string(body.get("refresh_token"), &property_name("refresh_token"))?;
        }
        if body.get("scope").is_some_and(|scope| scope.as_str().is_none()) {
            let message = "\"response\" body \"scope\" property must be a string";
            return Err(processing(message, Code::InvalidResponse));
        }
        let mut claims = None;
        if body.contains_key("id_token") {
            let id_token = assert_string(body.get("id_token"), &property_name("id_token"))?;
            claims = Some(validate_id_token(id_token, &self.configuration, self.epoch_seconds(), requires_auth_time)?);
        }
        if !matches!(token_type.as_str(), "dpop" | "bearer") {
            return Err(unsupported("unsupported `token_type` value"));
        }
        Ok(Tokens { body, claims })
    }
}

fn only<'a>(parameters: &'a UrlSearchParams, name: &str) -> Result<Option<&'a str>> {
    let mut values = parameters.iter().filter(|(key, _)| *key == name).map(|(_, value)| value);
    let first = values.next();
    if values.next().is_some() {
        let message = format!("\"{name}\" parameter must be provided only once");
        return Err(processing(message, Code::InvalidResponse));
    }
    Ok(first)
}

fn assert_max_age(max_age: f64) -> Result<()> {
    let Some(complaint) = number_complaint(Some(max_age), true) else {
        return Ok(());
    };
    let is_type_error = !max_age.is_finite();
    let code = if is_type_error { "ERR_INVALID_ARG_TYPE" } else { "ERR_INVALID_ARG_VALUE" };
    Err(invalid_argument(format!("\"maxAge\" argument {complaint}"), code))
}
