use hmac::{Hmac, KeyInit, Mac};
use js_compat::base64;
use sha2::Sha256;
use subtle::ConstantTimeEq;

use crate::js;

fn sign(email: &str, secret: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any length");
    mac.update(b"unsubscribe:v1:");
    mac.update(email.as_bytes());
    base64::encode_url(mac.finalize().into_bytes())
}

pub fn sign_unsubscribe_token(email: &str, secret: &str) -> String {
    let normalized = js::trim(email).to_lowercase();
    format!("{}.{}", base64::encode_url(&normalized), sign(&normalized, secret))
}

pub fn verify_unsubscribe_token(token: &str, secret: &str) -> Option<String> {
    let (encoded_email, signature) = token.split_once('.')?;
    if encoded_email.is_empty() || signature.is_empty() || signature.contains('.') || secret.is_empty() {
        return None;
    }
    let email = String::from_utf8_lossy(&base64::decode(encoded_email)).into_owned();
    let is_valid: bool = sign(&email, secret).as_bytes().ct_eq(signature.as_bytes()).into();
    is_valid.then_some(email)
}
