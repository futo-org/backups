use component::{Error, Result};
use js_compat::base64::from_base64_url;
use js_compat::{JsObject, JsValue, json_parse};

use super::Configuration;
use super::errors::{Code, invalid_argument, processing, unsupported};
use super::response::assert_number;
use crate::utils::js::{decode_text, from_js_error};

const CLOCK_TOLERANCE_SECONDS: f64 = 30.0;

/// Decodes a token and checks what does not depend on its use. Like openid-client, it leaves the signature alone.
fn validate_jwt(token: &str, now: f64, check_algorithm: impl FnOnce(&JsObject) -> Result<()>) -> Result<JsObject> {
    let parts: Vec<_> = token.split('.').collect();
    let (header, payload) = match parts[..] {
        [header, payload, _] => (header, payload),
        [_, _, _, _, _] => return Err(unsupported("JWE decryption is not configured")),
        _ => return Err(processing("Invalid JWT", Code::InvalidResponse)),
    };
    let header = parse_part(header, "Header")?;
    check_algorithm(&header)?;
    if header.contains_key("crit") {
        return Err(unsupported("no JWT \"crit\" header parameter extensions are supported"));
    }
    let claims = parse_part(payload, "Payload")?;
    if let Some(expiry) = timestamp(&claims, "exp", "expiration time")?
        && expiry <= now - CLOCK_TOLERANCE_SECONDS
    {
        let message = "unexpected JWT \"exp\" (expiration time) claim value, expiration is past current timestamp";
        return Err(processing(message, Code::JwtTimestampCheck));
    }
    timestamp(&claims, "iat", "issued at")?;
    if claims.get("iss").is_some_and(|issuer| issuer.as_str().is_none()) {
        return Err(unexpected_type("iss", "issuer"));
    }
    if let Some(start) = timestamp(&claims, "nbf", "not before")?
        && start > now + CLOCK_TOLERANCE_SECONDS
    {
        return Err(processing("unexpected JWT \"nbf\" (not before) claim value", Code::JwtTimestampCheck));
    }
    match claims.get("aud") {
        None | Some(JsValue::String(_) | JsValue::Array(_)) => Ok(claims),
        Some(_) => Err(unexpected_type("aud", "audience")),
    }
}

fn parse_part(part: &str, name: &str) -> Result<JsObject> {
    let failed = |cause: Error| {
        let message = format!("failed to parse JWT {name} body as base64url encoded JSON");
        processing(message, Code::ParseError).with_cause(cause)
    };
    let bytes = from_base64_url(part).map_err(|error| {
        let message = "The input to be decoded is not correctly encoded.";
        failed(invalid_argument(message, "ERR_INVALID_ARG_VALUE").with_cause(from_js_error(error)))
    })?;
    match json_parse(&decode_text(&bytes)).map_err(|error| failed(from_js_error(error)))? {
        JsValue::Object(part) => Ok(part),
        _ => Err(processing(format!("JWT {name} must be a top level object"), Code::InvalidResponse)),
    }
}

fn unexpected_type(claim: &str, name: &str) -> Error {
    processing(format!("unexpected JWT \"{claim}\" ({name}) claim type"), Code::InvalidResponse)
}

fn timestamp(claims: &JsObject, claim: &str, name: &str) -> Result<Option<f64>> {
    match claims.get(claim) {
        None => Ok(None),
        Some(JsValue::Number(seconds)) => Ok(Some(*seconds)),
        Some(_) => Err(unexpected_type(claim, name)),
    }
}

fn check_algorithm(header: &JsObject, supported: Option<&JsValue>, fallback: Option<&str>) -> Result<()> {
    let algorithm = header.get("alg");
    let is_expected = match (supported.and_then(JsValue::as_array), fallback) {
        (Some(supported), _) => algorithm.is_some_and(|algorithm| supported.contains(algorithm)),
        (None, Some(fallback)) => algorithm.and_then(JsValue::as_str) == Some(fallback),
        (None, None) => {
            let message = "missing client or server configuration to verify used JWT \"alg\" header parameter";
            return Err(processing(message, None));
        }
    };
    if is_expected {
        return Ok(());
    }
    Err(processing("unexpected JWT \"alg\" header parameter", Code::InvalidResponse))
}

fn check_presence(claims: &JsObject, required: &[(&str, &str)]) -> Result<()> {
    match required.iter().find(|(claim, _)| claims.get(claim).is_none()) {
        Some((claim, name)) => {
            Err(processing(format!("JWT \"{claim}\" ({name}) claim missing"), Code::InvalidResponse))
        }
        None => Ok(()),
    }
}

fn check_issuer(claims: &JsObject, configuration: &Configuration) -> Result<()> {
    if claims.get("iss").and_then(JsValue::as_str) == Some(&configuration.expected_issuer(claims)) {
        return Ok(());
    }
    Err(processing("unexpected JWT \"iss\" (issuer) claim value", Code::JwtClaimComparison))
}

fn check_audience(claims: &JsObject, client_id: &str) -> Result<()> {
    let is_client = |audience: &JsValue| audience.as_str() == Some(client_id);
    let is_expected = match claims.get("aud") {
        Some(JsValue::Array(audiences)) => audiences.iter().any(is_client),
        audience => audience.is_some_and(is_client),
    };
    if is_expected {
        return Ok(());
    }
    Err(processing("unexpected JWT \"aud\" (audience) claim value", Code::JwtClaimComparison))
}

fn check_authorized_party(claims: &JsObject, client_id: &str) -> Result<()> {
    if claims.get("aud").and_then(JsValue::as_array).is_none_or(|audiences| audiences.len() == 1) {
        return Ok(());
    }
    let message = match claims.get("azp") {
        None => "ID Token \"aud\" (audience) claim includes additional untrusted audiences",
        Some(party) if party.as_str() == Some(client_id) => return Ok(()),
        Some(_) => "unexpected ID Token \"azp\" (authorized party) claim value",
    };
    Err(processing(message, Code::JwtClaimComparison))
}

const ID_TOKEN_CLAIMS: [(&str, &str); 5] =
    [("aud", "audience"), ("exp", "expiration time"), ("iat", "issued at"), ("iss", "issuer"), ("sub", "subject")];

pub fn validate_id_token(
    token: &str,
    configuration: &Configuration,
    now: f64,
    requires_auth_time: bool,
) -> Result<JsObject> {
    let supported = configuration.metadata("id_token_signing_alg_values_supported");
    let claims = validate_jwt(token, now, |header| check_algorithm(header, supported, Some("RS256")))?;
    check_presence(&claims, &ID_TOKEN_CLAIMS)?;
    if requires_auth_time {
        check_presence(&claims, &[("auth_time", "authentication time")])?;
    }
    check_issuer(&claims, configuration)?;
    check_audience(&claims, configuration.client_id())?;
    if claims.get("sub").is_none_or(|subject| subject.as_str().is_none()) {
        return Err(unexpected_type("sub", "subject"));
    }
    check_authorized_party(&claims, configuration.client_id())?;
    if let Some(auth_time) = claims.get("auth_time") {
        assert_number(auth_time.as_f64(), true, "ID Token \"auth_time\" (authentication time)")?;
    }
    Ok(claims)
}

/// The nonce is never sent, so a token must not have one.
pub fn check_absent_nonce(claims: &JsObject) -> Result<()> {
    if claims.contains_key("nonce") {
        return Err(processing("unexpected ID Token \"nonce\" claim value", Code::JwtClaimComparison));
    }
    Ok(())
}

pub fn check_max_age(claims: &JsObject, max_age: f64, now: f64) -> Result<()> {
    let auth_time = claims.get("auth_time").and_then(JsValue::as_f64).unwrap_or(f64::NAN);
    if auth_time + max_age < now - CLOCK_TOLERANCE_SECONDS {
        let message = "too much time has elapsed since the last End-User authentication";
        return Err(processing(message, Code::JwtTimestampCheck));
    }
    Ok(())
}

pub fn validate_user_info_token(token: &str, configuration: &Configuration, now: f64) -> Result<JsObject> {
    let supported = configuration.metadata("userinfo_signing_alg_values_supported");
    let claims = validate_jwt(token, now, |header| check_algorithm(header, supported, None))?;
    if claims.contains_key("aud") {
        check_audience(&claims, configuration.client_id())?;
    }
    if claims.contains_key("iss") {
        check_issuer(&claims, configuration)?;
    }
    Ok(claims)
}
