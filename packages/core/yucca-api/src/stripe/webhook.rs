use component::{Error, Result};
use hmac::{Hmac, KeyInit, Mac};
use js_compat::numbers::parse_int_decimal;
use js_compat::uri::encode_uri_component;
use js_compat::utf16::{is_js_space, len, slice, trim_start};
use js_compat::{JsDate, JsValue, json_parse, trim};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::utils::js::from_js_error;

const TOLERANCE_SECONDS: f64 = 300.0;
const MAX_METADATA_LENGTH: usize = 100;
const DOCS: &str = "https://docs.stripe.com/webhooks/signature";

/// `stripe.webhooks.constructEvent`
pub fn construct_event(body: &[u8], header: &str, secret: &str, now: JsDate) -> Result<JsValue> {
    let payload = String::from_utf8_lossy(body.strip_prefix(b"\xef\xbb\xbf").unwrap_or(body));
    if header.is_empty() {
        return Err(Error::plain("No stripe-signature header value was provided."));
    }
    let signed = SignedHeader::parse(header)?;
    if secret.bytes().all(|byte| matches!(byte, b' ' | b'\t' | b'\r' | b'\n' | 0x0c | 0x0b)) {
        return Err(Error::plain("No webhook secret value was provided. It should start with `whsec_`"));
    }
    if !signed.matches(&payload, secret)? {
        return Err(Error::plain(mismatch_message(header, &payload, secret)));
    }
    let age = now.millis().div_euclid(1000) as f64 - signed.timestamp;
    if age > TOLERANCE_SECONDS {
        return Err(Error::plain("Timestamp outside the tolerance zone"));
    }
    let event = json_parse(&payload).map_err(from_js_error)?;
    if event.get("object").and_then(JsValue::as_str) == Some("v2.core.event") {
        return Err(Error::plain(
            "You passed a thin event notification to a function that expects a webhook. \
             Use the corresponding EventNotification method instead.",
        ));
    }
    Ok(event)
}

struct SignedHeader<'a> {
    timestamp: f64,
    signatures: Vec<&'a str>,
}

impl<'a> SignedHeader<'a> {
    fn parse(header: &'a str) -> Result<Self> {
        let mut signed = Self { timestamp: -1.0, signatures: Vec::new() };
        for item in header.split(',') {
            let mut parts = item.split('=');
            match (parts.next(), parts.next()) {
                (Some("t"), value) => signed.timestamp = value.map_or(f64::NAN, parse_int_decimal),
                (Some("v1"), value) => signed.signatures.push(value.unwrap_or_default()),
                _ => {}
            }
        }
        if signed.timestamp == -1.0 {
            return Err(Error::plain("Unable to extract timestamp and signatures from header"));
        }
        if signed.signatures.is_empty() {
            return Err(Error::plain("No signatures found with expected scheme"));
        }
        Ok(signed)
    }

    fn matches(&self, payload: &str, secret: &str) -> Result<bool> {
        let timestamp = js_compat::number_to_string(self.timestamp);
        let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes keys of any length");
        mac.update(timestamp.as_bytes());
        mac.update(b".");
        mac.update(payload.as_bytes());
        let expected = hex::encode(mac.finalize().into_bytes());
        let mut is_match = false;
        for signature in &self.signatures {
            if signature.is_empty() {
                return Err(Error::plain("secureCompare must receive two arguments"));
            }
            is_match |= compare(&expected, signature)?;
        }
        Ok(is_match)
    }
}

/// `timingSafeEqual` throws when texts of one length differ in their number of bytes.
fn compare(expected: &str, signature: &str) -> Result<bool> {
    if expected.len() != len(signature) {
        return Ok(false);
    }
    if expected.len() != signature.len() {
        let message = "Input buffers must have the same byte length";
        return Err(Error::new("RangeError", message).with_code("ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH"));
    }
    Ok(expected.as_bytes().ct_eq(signature.as_bytes()).into())
}

#[derive(Default)]
struct DebugMetadata {
    secret: Option<Option<String>>,
    destination: Option<Option<String>>,
    payload: Option<Option<String>>,
}

impl DebugMetadata {
    fn parse(header: &str) -> Self {
        let mut metadata = Self::default();
        for (index, item) in header.split(',').enumerate() {
            let item = if index > 0 { trim_start(item) } else { item };
            let (key, value) = item.split_once('=').map_or((item, None), |(key, value)| (key, Some(value)));
            let entry = match key {
                "secret" => &mut metadata.secret,
                "destination" => &mut metadata.destination,
                "payload" => &mut metadata.payload,
                _ => continue,
            };
            entry.get_or_insert_with(|| value.and_then(safe_value));
        }
        metadata
    }

    fn payload_hash(&self) -> Option<String> {
        let hash = self.payload.as_ref()?.as_ref()?;
        let is_hash = hash.len() == 8 && hash.bytes().all(|byte| byte.is_ascii_hexdigit());
        is_hash.then(|| hash.to_ascii_lowercase())
    }
}

fn safe_value(value: &str) -> Option<String> {
    let value = Some(value).filter(|value| len(value) <= MAX_METADATA_LENGTH).map(trim)?;
    (!value.is_empty()).then(|| value.to_owned())
}

fn mismatch_message(header: &str, payload: &str, secret: &str) -> String {
    let metadata = DebugMetadata::parse(header);
    wrong_secret_message(&metadata, secret)
        .or_else(|| altered_payload_message(&metadata.payload_hash()?, payload))
        .unwrap_or_else(|| unknown_mismatch_message(secret))
}

fn wrong_secret_message(metadata: &DebugMetadata, secret: &str) -> Option<String> {
    let masked = metadata.secret.as_ref()?.as_ref()?;
    let (length, masked_length) = (len(secret), len(masked));
    let suffix = slice(secret, -4, None);
    if !masked.contains('*') || (length == masked_length && suffix == slice(masked, -4, None)) {
        return None;
    }
    let destination = metadata.destination.iter().flatten().next();
    let destination = destination.map(|id| format!("/{}", encode_uri_component(id))).unwrap_or_default();
    Some(format!(
        "Webhook signature verification failed. This request may not have originated from Stripe.\n\n\
         The signing secret you provided is {length} characters long and ends in `{suffix}`. \
         However, the signing secret for this destination is {masked_length} characters long \
         and looks like `{masked}`. Ensure you're using the signing secret for this destination, \
         as shown on the Dashboard: https://dashboard.stripe.com/webhooks{destination}\n\n\
         Learn more: {DOCS}"
    ))
}

fn altered_payload_message(expected_hash: &str, payload: &str) -> Option<String> {
    let digest = Sha256::digest(payload);
    let actual_hash = hex::encode(&digest[digest.len() - 4..]);
    (expected_hash != actual_hash).then(|| {
        format!(
            "Webhook signature verification failed.\n\n\
             The request body you passed to this function differs from the request body sent by Stripe \
             to this webhook destination.\n\
             The SHA-256 hash of the body should end in `{expected_hash}`. However, \
             the SHA-256 hash of the body you provided ends in `{actual_hash}`.\n\n\
             Make sure your code does not reformat or otherwise alter the raw HTTP request body \
             before passing it to this function.\n\n\
             Learn more: {DOCS}"
        )
    })
}

fn unknown_mismatch_message(secret: &str) -> String {
    let note = "\n\nNote: The provided signing secret contains whitespace. \
         This often indicates an extra newline or space is in the value";
    let note = if secret.contains(is_js_space) { note } else { "" };
    format!(
        "No signatures found matching the expected signature for payload. \
         Are you passing the raw request body you received from Stripe?\n\
         If a webhook request is being forwarded by a third-party tool, \
         ensure that the exact request body, including JSON formatting and new line style, is preserved.\n\
         \nLearn more about webhook signing and explore webhook integration examples for various frameworks at \
         {DOCS}\n{note}"
    )
}
