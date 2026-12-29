use aws_lc_rs::agreement::{self, ECDH_P384};
use aws_lc_rs::digest::{Context, SHA512};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{
    ECDSA_P384_SHA384_ASN1, ECDSA_P384_SHA384_ASN1_SIGNING, EcdsaKeyPair, KeyPair, ML_DSA_65, ML_DSA_65_SIGNING,
    ParsedPublicKey, PqdsaKeyPair, PqdsaVerifier,
};
use component::{Error, Random, Result};
use js_compat::{JsObject, JsValue, base64, stringify};

use super::crypto_failure;
use crate::js;
use crate::zod::{Schema, StringCheck};

pub const HYBRID_ALGORITHM: &str = "ML-DSA-65-ES384";

const PREFIX: &[u8] = b"CompositeAlgorithmSignatures2025";
const LABEL: &[u8] = b"COMPSIG-MLDSA65-ECDSA-P384-SHA512";
const MLDSA_PUBLIC_KEY_BYTES: usize = 1952;
const MLDSA_SIGNATURE_BYTES: usize = 3309;
const MLDSA_SEED_BYTES: usize = 32;
const EC_POINT_BYTES: usize = 97;
const EC_SCALAR_BYTES: usize = 48;
const MAX_ECDSA_SIGNATURE_BYTES: usize = 104;
const EC_PRIVATE_KEY_PREFIX: [u8; 7] = [0x30, 0x3e, 0x02, 0x01, 0x01, 0x04, 0x30];
const EC_PRIVATE_KEY_SUFFIX: [u8; 9] = [0xa0, 0x07, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22];
const PRIVATE_KEY_BYTES: usize =
    MLDSA_SEED_BYTES + EC_PRIVATE_KEY_PREFIX.len() + EC_SCALAR_BYTES + EC_PRIVATE_KEY_SUFFIX.len();

const PRIVATE_JWK: Schema = Schema::Object(&[&[
    ("kty", Schema::Enum(&["AKP"])),
    ("alg", Schema::Enum(&[HYBRID_ALGORITHM])),
    (
        "pub",
        Schema::String(&[
            StringCheck::MinLength(1),
            StringCheck::Refine(|text| is_strict(text, MLDSA_PUBLIC_KEY_BYTES + EC_POINT_BYTES)),
        ]),
    ),
    (
        "priv",
        Schema::String(&[StringCheck::MinLength(1), StringCheck::Refine(|text| is_strict(text, PRIVATE_KEY_BYTES))]),
    ),
]]);

fn is_strict(text: &str, length: usize) -> bool {
    let bytes = base64::decode(text);
    bytes.len() == length && base64::encode_url(&bytes) == text
}

pub struct HybridPublicKey {
    mldsa: PqdsaVerifier,
    ecdsa: ParsedPublicKey,
}

pub struct HybridPrivateKey {
    mldsa: PqdsaKeyPair,
    ecdsa: EcdsaKeyPair,
    public: HybridPublicKey,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HybridJwks {
    pub private_jwk: String,
    pub public_jwk: String,
}

fn message_representative(signing_input: &str) -> Vec<u8> {
    let mut hash = Context::new(&SHA512);
    hash.update(signing_input.as_bytes());
    [PREFIX, LABEL, &[0], hash.finish().as_ref()].concat()
}

impl HybridPublicKey {
    pub fn from_bytes(public_key: &[u8]) -> Result<Self> {
        let (mldsa, ecdsa) = public_key
            .split_at_checked(MLDSA_PUBLIC_KEY_BYTES)
            .ok_or_else(|| Error::plain(format!("Malformed {HYBRID_ALGORITHM} public key")))?;
        let mldsa = ParsedPublicKey::new(&ML_DSA_65, mldsa).map_err(crypto_failure)?;
        Ok(Self {
            mldsa: PqdsaVerifier::new(&mldsa).map_err(crypto_failure)?,
            ecdsa: ParsedPublicKey::new(&ECDSA_P384_SHA384_ASN1, ecdsa).map_err(crypto_failure)?,
        })
    }

    pub fn verify(&self, signing_input: &str, signature: &[u8]) -> bool {
        if signature.len() <= MLDSA_SIGNATURE_BYTES
            || signature.len() > MLDSA_SIGNATURE_BYTES + MAX_ECDSA_SIGNATURE_BYTES
        {
            return false;
        }
        let message = message_representative(signing_input);
        let (mldsa, ecdsa) = signature.split_at(MLDSA_SIGNATURE_BYTES);
        self.mldsa.verify_with_context(&message, LABEL, mldsa).is_ok() && self.ecdsa.verify_sig(&message, ecdsa).is_ok()
    }
}

impl HybridPrivateKey {
    fn new(seed: &[u8], scalar: &[u8]) -> Result<(Self, Vec<u8>)> {
        let mldsa = PqdsaKeyPair::from_seed(&ML_DSA_65_SIGNING, seed).map_err(crypto_failure)?;
        let point = agreement::PrivateKey::from_private_key(&ECDH_P384, scalar)
            .map_err(crypto_failure)?
            .compute_public_key()
            .map_err(crypto_failure)?;
        let ecdsa =
            EcdsaKeyPair::from_private_key_and_public_key(&ECDSA_P384_SHA384_ASN1_SIGNING, scalar, point.as_ref())
                .map_err(crypto_failure)?;
        let public_key = [mldsa.public_key().as_ref(), point.as_ref()].concat();
        let public = HybridPublicKey::from_bytes(&public_key)?;
        Ok((Self { mldsa, ecdsa, public }, public_key))
    }

    pub fn sign(&self, signing_input: &str) -> Result<Vec<u8>> {
        let message = message_representative(signing_input);
        let mut signature = vec![0; MLDSA_SIGNATURE_BYTES];
        self.mldsa.sign_with_context(&message, LABEL, &mut signature).map_err(crypto_failure)?;
        let ecdsa = self.ecdsa.sign(&SystemRandom::new(), &message).map_err(crypto_failure)?;
        signature.extend_from_slice(ecdsa.as_ref());
        Ok(signature)
    }

    pub fn public_key(&self) -> &HybridPublicKey {
        &self.public
    }
}

pub fn parse_hybrid_private_jwk(json: &str) -> Result<HybridPrivateKey> {
    let jwk = PRIVATE_JWK.parse(&js::json_parse(json)?)?;
    let bytes = |key: &str| base64::decode(jwk.get(key).and_then(JsValue::as_str).unwrap_or_default());
    let private_key = bytes("priv");
    let malformed = || Error::plain(format!("Malformed {HYBRID_ALGORITHM} private key"));
    let (seed, ec_private_key) = private_key.split_at_checked(MLDSA_SEED_BYTES).ok_or_else(malformed)?;
    let scalar = ec_private_key
        .strip_prefix(&EC_PRIVATE_KEY_PREFIX)
        .and_then(|rest| rest.strip_suffix(&EC_PRIVATE_KEY_SUFFIX))
        .ok_or_else(malformed)?;
    HybridPrivateKey::new(seed, scalar)
        .ok()
        .filter(|(_, public_key)| *public_key == bytes("pub"))
        .map(|(key, _)| key)
        .ok_or_else(|| Error::plain(format!("{HYBRID_ALGORITHM} private key does not match its pub")))
}

pub fn generate_hybrid_jwks(random: &dyn Random) -> Result<HybridJwks> {
    let mut seed = [0; MLDSA_SEED_BYTES];
    random.fill(&mut seed);
    let mut scalar = [0; EC_SCALAR_BYTES];
    let public_key = loop {
        random.fill(&mut scalar);
        if agreement::PrivateKey::from_private_key(&ECDH_P384, &scalar).is_ok() {
            break HybridPrivateKey::new(&seed, &scalar)?.1;
        }
    };
    let private_key = [&seed[..], &EC_PRIVATE_KEY_PREFIX, &scalar, &EC_PRIVATE_KEY_SUFFIX].concat();
    let public_jwk =
        JsObject::new().with("kty", "AKP").with("alg", HYBRID_ALGORITHM).with("pub", base64::encode_url(public_key));
    let private_jwk = public_jwk.clone().with("priv", base64::encode_url(private_key));
    let json = |jwk: JsObject| stringify(&jwk.into()).unwrap_or_default();
    Ok(HybridJwks { private_jwk: json(private_jwk), public_jwk: json(public_jwk) })
}
