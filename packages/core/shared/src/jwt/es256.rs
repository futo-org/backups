use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{
    ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair, ParsedPublicKey,
};
use component::{Error, Result};
use js_compat::{JsValue, base64};

use super::{crypto_failure, jwt_error};

pub(super) struct Es256Key {
    private: EcdsaKeyPair,
    public: ParsedPublicKey,
}

impl Es256Key {
    pub fn from_pem(pem: &str) -> Result<Self> {
        let der = private_key_der(pem).ok_or_else(undecodable)?;
        let private = EcdsaKeyPair::from_private_key_der(&ECDSA_P256_SHA256_FIXED_SIGNING, &der)
            .map_err(|_| jwt_error("ES256 key must be an ECDSA P-256 private key"))?;
        let public =
            ParsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, private.public_key().as_ref()).map_err(crypto_failure)?;
        Ok(Self { private, public })
    }

    pub fn sign(&self, signing_input: &str) -> Result<Vec<u8>> {
        let signature = self.private.sign(&SystemRandom::new(), signing_input.as_bytes()).map_err(crypto_failure)?;
        Ok(signature.as_ref().to_vec())
    }

    pub fn verify(&self, signing_input: &str, signature: &[u8]) -> bool {
        self.public.verify_sig(signing_input.as_bytes(), signature).is_ok()
    }
}

fn undecodable() -> Error {
    const MESSAGE: &str = "error:1E08010C:DECODER routines::unsupported";
    const CODE: &str = "ERR_OSSL_UNSUPPORTED";
    Error::plain(MESSAGE)
        .with_code(CODE)
        .with_field("opensslErrorStack", vec![JsValue::from(MESSAGE)])
        .with_field("library", "DECODER routines")
        .with_field("reason", "unsupported")
        .with_field("code", CODE)
}

fn private_key_der(pem: &str) -> Option<Vec<u8>> {
    let mut lines = pem.strip_prefix('\u{feff}').unwrap_or(pem).lines().map(str::trim_end);
    let label = lines
        .by_ref()
        .filter_map(|line| line.strip_prefix("-----BEGIN ")?.strip_suffix("-----"))
        .find(|label| label.ends_with("PRIVATE KEY"))?;
    let end = format!("-----END {label}-----");
    let mut encoded = String::with_capacity(pem.len());
    loop {
        match lines.next()? {
            line if line == end => break,
            line => encoded.push_str(line),
        }
    }
    let mut der = base64::decode(&encoded);
    let length = sequence_length(&der).filter(|length| *length <= der.len() && base64::encode(&der) == encoded)?;
    der.truncate(length);
    Some(der)
}

fn sequence_length(der: &[u8]) -> Option<usize> {
    const SEQUENCE: u8 = 0x30;
    let (header, length) = match der {
        [SEQUENCE, 0x81, length, ..] => (3, usize::from(*length)),
        [SEQUENCE, 0x82, high, low, ..] => (4, usize::from(*high) << 8 | usize::from(*low)),
        [SEQUENCE, length @ 0..=0x7f, ..] => (2, usize::from(*length)),
        _ => return None,
    };
    Some(header + length)
}
