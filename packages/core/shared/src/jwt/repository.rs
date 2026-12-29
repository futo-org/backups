use component::{Ctx, FromJs, Model, Result, ToJs, component, model};
use js_compat::{JsObject, JsValue, base64, stringify};

use super::es256::Es256Key;
use super::hybrid::{HYBRID_ALGORITHM, HybridPrivateKey, parse_hybrid_private_jwk};
use super::jwt_error;
use crate::js;

const ES256: &str = "ES256";

#[derive(Clone, Debug, PartialEq)]
pub enum JwtDuration {
    Text(String),
    Seconds(f64),
}

impl ToJs for JwtDuration {
    fn to_js(&self) -> JsValue {
        match self {
            Self::Text(text) => text.as_str().into(),
            Self::Seconds(seconds) => (*seconds).into(),
        }
    }
}

impl FromJs for JwtDuration {
    fn from_js(value: JsValue) -> Result<Self> {
        match value {
            JsValue::String(text) => Ok(Self::Text(text)),
            JsValue::Number(seconds) => Ok(Self::Seconds(seconds)),
            value => Err(model::mismatch("JwtDuration", &value)),
        }
    }
}

#[derive(Clone, Debug, Model)]
pub struct JwtKeys {
    #[model(optional, rename = "es256PrivateKey")]
    pub es256_private_key: Option<String>,
    #[model(optional)]
    pub hybrid_private_key: Option<String>,
    pub expires_in: JwtDuration,
}

#[derive(Clone, Debug, Default, Model)]
pub struct JwtSignOptions {
    #[model(optional)]
    pub audience: Option<String>,
    #[model(optional)]
    pub subject: Option<String>,
    #[model(optional)]
    pub expires_in: Option<JwtDuration>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct JwtVerifyOptions {
    #[model(optional)]
    pub audience: Option<String>,
    #[model(optional)]
    pub subject: Option<String>,
}

#[component]
pub struct JwtRepository {
    ctx: Ctx,
    es256: Option<Es256Key>,
    hybrid: Option<HybridPrivateKey>,
    expires_in: JwtDuration,
}

struct Token<'a> {
    signing_input: &'a str,
    header: &'a str,
    payload: &'a str,
    signature: Vec<u8>,
}

fn non_empty(text: Option<&String>) -> Option<&str> {
    text.map(String::as_str).filter(|text| !text.is_empty())
}

fn seconds_per_unit(unit: &str) -> Option<f64> {
    Some(match unit.to_ascii_lowercase().as_str() {
        "ms" => 0.001,
        "s" => 1.0,
        "m" => 60.0,
        "h" => 3600.0,
        "d" => 86_400.0,
        "w" => 604_800.0,
        "y" => 31_557_600.0,
        _ => return None,
    })
}

fn to_seconds(duration: &JwtDuration) -> Result<f64> {
    let text = match duration {
        JwtDuration::Seconds(seconds) => return Ok(*seconds),
        JwtDuration::Text(text) => text,
    };
    let trimmed = js::trim(text);
    let digits = trimmed.len() - trimmed.trim_start_matches(|digit: char| digit.is_ascii_digit()).len();
    let (amount, unit) = trimmed.split_at(digits);
    seconds_per_unit(unit.trim_start_matches(js::is_space))
        .filter(|_| !amount.is_empty())
        .map(|unit| (js::to_number(amount) * unit).floor())
        .ok_or_else(|| jwt_error(format!("Invalid duration \"{text}\"")))
}

fn encode_segment(value: JsObject) -> String {
    base64::encode_url(stringify(&value.into()).unwrap_or_default())
}

fn decode_segment(segment: &str) -> Result<JsObject> {
    match js::json_parse(&String::from_utf8_lossy(&base64::decode(segment))) {
        Ok(JsValue::Object(object)) => Ok(object),
        _ => Err(jwt_error("Malformed token")),
    }
}

fn split_token(token: &str) -> Result<Token<'_>> {
    let is_segment = |part: &str| {
        !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    };
    let split = || {
        let (signing_input, signature) = token.rsplit_once('.')?;
        let (header, payload) = signing_input.split_once('.')?;
        let is_token = [header, payload, signature].into_iter().all(is_segment);
        is_token.then(|| Token { signing_input, header, payload, signature: base64::decode(signature) })
    };
    split().ok_or_else(|| jwt_error("Malformed token"))
}

fn is_audience(claim: Option<&JsValue>, audience: &str) -> bool {
    let is_match = |value: &JsValue| value.as_str() == Some(audience);
    claim.is_some_and(|claim| is_match(claim) || claim.as_array().is_some_and(|values| values.iter().any(is_match)))
}

#[component]
impl JwtRepository {
    pub fn new(ctx: Ctx, keys: JwtKeys) -> Result<Self> {
        Ok(Self {
            ctx,
            es256: non_empty(keys.es256_private_key.as_ref()).map(Es256Key::from_pem).transpose()?,
            hybrid: non_empty(keys.hybrid_private_key.as_ref()).map(parse_hybrid_private_jwk).transpose()?,
            expires_in: keys.expires_in,
        })
    }

    pub fn is_configured(&self) -> bool {
        self.hybrid.is_some() || self.es256.is_some()
    }

    pub fn sign(&self, payload: JsObject, #[js(optional)] options: JwtSignOptions) -> Result<String> {
        let issued_at = self.now();
        let lifetime = to_seconds(options.expires_in.as_ref().unwrap_or(&self.expires_in))?;
        let mut claims = payload.with("iat", issued_at).with("exp", issued_at + lifetime);
        for (claim, value) in [("aud", &options.audience), ("sub", &options.subject)] {
            if let Some(value) = non_empty(value.as_ref()) {
                claims.insert(claim, value);
            }
        }
        if let Some(key) = &self.hybrid {
            seal(HYBRID_ALGORITHM, claims, |signing_input| key.sign(signing_input))
        } else if let Some(key) = &self.es256 {
            seal(ES256, claims, |signing_input| key.sign(signing_input))
        } else {
            Err(jwt_error("No JWT signing key is configured"))
        }
    }

    pub fn verify(&self, token: &str, options: JwtVerifyOptions) -> Result<JsObject> {
        let token = split_token(token)?;
        let header = decode_segment(token.header)?;
        if !self.verify_signature(header.get("alg").and_then(JsValue::as_str), &token) {
            return Err(jwt_error("Invalid signature"));
        }
        let claims = decode_segment(token.payload)?;
        self.validate_claims(&claims, &options)?;
        Ok(claims)
    }

    pub fn decode(&self, token: &str) -> Result<JsObject> {
        decode_segment(split_token(token)?.payload)
    }

    fn now(&self) -> f64 {
        self.ctx.now().millis().div_euclid(1000) as f64
    }

    fn verify_signature(&self, algorithm: Option<&str>, token: &Token<'_>) -> bool {
        match (algorithm, &self.hybrid, &self.es256) {
            (Some(HYBRID_ALGORITHM), Some(key), _) => key.public_key().verify(token.signing_input, &token.signature),
            (Some(ES256), _, Some(key)) => key.verify(token.signing_input, &token.signature),
            _ => false,
        }
    }

    fn validate_claims(&self, claims: &JsObject, options: &JwtVerifyOptions) -> Result<()> {
        let now = self.now();
        let is_outside = |claim: &str, is_valid: &dyn Fn(f64) -> bool| {
            claims.get(claim).is_some_and(|value| !value.as_f64().is_some_and(is_valid))
        };
        if is_outside("exp", &|expiry| now < expiry) {
            return Err(jwt_error("Token expired"));
        }
        if is_outside("nbf", &|not_before| now >= not_before) {
            return Err(jwt_error("Token not yet valid"));
        }
        if options.audience.as_deref().is_some_and(|audience| !is_audience(claims.get("aud"), audience)) {
            return Err(jwt_error("Invalid audience"));
        }
        let subject = claims.get("sub").and_then(JsValue::as_str);
        if options.subject.is_some() && subject != options.subject.as_deref() {
            return Err(jwt_error("Invalid subject"));
        }
        Ok(())
    }
}

fn seal(algorithm: &str, claims: JsObject, sign: impl Fn(&str) -> Result<Vec<u8>>) -> Result<String> {
    let header = JsObject::new().with("alg", algorithm).with("typ", "JWT");
    let mut token = format!("{}.{}", encode_segment(header), encode_segment(claims));
    let signature = sign(&token)?;
    token.push('.');
    token.push_str(&base64::encode_url(signature));
    Ok(token)
}
