use bytes::Bytes;
use component::{Ctx, Model, js_function};
use hmac::{Hmac, KeyInit, Mac};
use js_compat::{base64, to_number};
use sha2::Sha256;
use subtle::ConstantTimeEq;

const TOLERANCE_SECONDS: f64 = 5.0 * 60.0;

#[derive(Clone, Debug, Default, Model)]
pub struct SvixHeaders {
    #[model(optional)]
    pub id: Option<String>,
    #[model(optional)]
    pub timestamp: Option<String>,
    #[model(optional)]
    pub signature: Option<String>,
}

fn present(text: &Option<String>) -> Option<&str> {
    text.as_deref().filter(|text| !text.is_empty())
}

fn digest(secret: &str, id: &str, timestamp: &str, raw_body: &[u8]) -> [u8; 32] {
    let key = base64::decode(secret.strip_prefix("whsec_").unwrap_or(secret));
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).expect("HMAC takes keys of any length");
    mac.update(format!("{id}.{timestamp}.").as_bytes());
    mac.update(raw_body);
    mac.finalize().into_bytes().into()
}

fn matches(entry: &str, expected: &[u8]) -> bool {
    let mut parts = entry.split(',');
    match (parts.next(), parts.next()) {
        (Some("v1"), Some(value)) if !value.is_empty() => base64::decode(value).ct_eq(expected).into(),
        _ => false,
    }
}

#[js_function]
pub fn verify_svix_signature(
    ctx: &Ctx,
    headers: &SvixHeaders,
    raw_body: &Bytes,
    secret: &str,
    now: Option<f64>,
) -> bool {
    let present = (present(&headers.id), present(&headers.timestamp), present(&headers.signature));
    let (Some(id), Some(timestamp), Some(signature)) = present else {
        return false;
    };
    if secret.is_empty() {
        return false;
    }
    let now = now.unwrap_or_else(|| ctx.now().millis() as f64);
    let sent_at = to_number(timestamp);
    if !sent_at.is_finite() || (now / 1000.0 - sent_at).abs() > TOLERANCE_SECONDS {
        return false;
    }
    let expected = digest(secret, id, timestamp, raw_body);
    signature.split(' ').any(|entry| matches(entry, &expected))
}
