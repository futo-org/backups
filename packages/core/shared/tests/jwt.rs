#![cfg(feature = "server")]

mod support;

use backups_shared::jwt::{
    HybridPublicKey, JwtDuration, JwtKeys, JwtRepository, JwtSignOptions, JwtVerifyOptions, generate_hybrid_jwks,
    parse_hybrid_private_jwk,
};
use component::FromJs;
use js_compat::{JsObject, JsValue, base64, json_parse, stringify};
use support::world::World;
use support::{array, assert_json, fixture, json, number, outcome, rows, text};

struct Vectors {
    vectors: JsValue,
}

impl Vectors {
    fn load() -> Self {
        Self { vectors: fixture("jwt.json") }
    }

    fn get(&self, name: &str) -> &JsValue {
        self.vectors.get(name).unwrap()
    }

    fn world(&self) -> std::sync::Arc<World> {
        World::at(number(self.get("now")) as i64)
    }

    fn key(&self, name: &str) -> Option<String> {
        self.get("keys").get(name).map(|key| text(key).to_owned())
    }

    fn repository(&self, name: &str) -> JwtRepository {
        let keys = JwtKeys {
            es256_private_key: self.key("es256").filter(|_| matches!(name, "es256" | "both")),
            hybrid_private_key: self.key("hybrid").filter(|_| matches!(name, "hybrid" | "both")),
            expires_in: JwtDuration::Text("1h".into()),
        };
        JwtRepository::new(self.world().ctx(), keys).unwrap()
    }

    fn configured(&self, es256_private_key: Option<&str>, hybrid_private_key: Option<&str>) -> JsValue {
        let keys = JwtKeys {
            es256_private_key: es256_private_key.map(str::to_owned),
            hybrid_private_key: hybrid_private_key.map(str::to_owned),
            expires_in: JwtDuration::Text("1d".into()),
        };
        outcome(JwtRepository::new(self.world().ctx(), keys).map(|repository| repository.is_configured()))
    }

    fn assert_checks(&self, name: &str, token: &str, options: JwtVerifyOptions, verified: &JsValue, decoded: &JsValue) {
        let repository = self.repository(name);
        assert_json(&outcome(repository.verify(token, options)), verified, token);
        assert_json(&outcome(repository.decode(token)), decoded, token);
    }
}

#[test]
fn keys() {
    let vectors = Vectors::load();
    for [pem, expected] in rows(vectors.get("pems")) {
        assert_json(&vectors.configured(Some(text(pem)), None), expected, text(pem));
    }
    for [jwk, expected] in rows(vectors.get("jwkTexts")) {
        assert_json(&vectors.configured(None, Some(text(jwk))), expected, text(jwk));
    }
    let JsValue::Object(jwk) = json_parse(&vectors.key("hybrid").unwrap()).unwrap() else { unreachable!() };
    for [changes, removed, expected] in rows(vectors.get("jwks")) {
        let mut changed = jwk.clone();
        changed.extend(changes.as_object().unwrap().clone());
        for key in array(removed) {
            changed.remove(text(key));
        }
        let changed = stringify(&changed.into()).unwrap();
        assert_json(&vectors.configured(None, Some(&changed)), expected, &json(changes));
    }
}

#[test]
fn durations() {
    let vectors = Vectors::load();
    let repository = vectors.repository("es256");
    for [duration, expected] in rows(vectors.get("durations")) {
        let options = JwtSignOptions {
            expires_in: Some(JwtDuration::from_js(duration.clone()).unwrap()),
            ..JwtSignOptions::default()
        };
        let expiry = repository
            .sign(JsObject::new(), options)
            .and_then(|token| repository.decode(&token))
            .map(|claims| claims.get("exp").cloned().unwrap());
        assert_json(&outcome(expiry), expected, &json(duration));
    }
}

#[test]
fn signs_the_same_header_and_claims() {
    let vectors = Vectors::load();
    for [name, payload, options, expected] in rows(vectors.get("signed")) {
        let payload = payload.as_object().unwrap().clone();
        let options = JwtSignOptions::from_js(options.clone()).unwrap();
        let actual = vectors.repository(text(name)).sign(payload, options);
        match (actual, expected.get("ok")) {
            (Ok(actual), Some(expected)) => {
                let signing_input = |token: &str| token.rsplit_once('.').unwrap().0.to_owned();
                assert_eq!(signing_input(&actual), signing_input(text(expected)));
                let repository = vectors.repository("both");
                for token in [actual.as_str(), text(expected)] {
                    repository.verify(token, JwtVerifyOptions::default()).unwrap();
                }
            }
            (actual, _) => assert_json(&outcome(actual), expected, text(name)),
        }
    }
}

#[test]
fn verifies_crafted_tokens() {
    let vectors = Vectors::load();
    for [token, options, verified, decoded] in rows(vectors.get("crafted")) {
        let options = JwtVerifyOptions::from_js(options.clone()).unwrap();
        vectors.assert_checks("both", text(token), options, verified, decoded);
    }
}

fn edited(base: &str, edits: &JsValue) -> String {
    const MLDSA_SIGNATURE_BYTES: usize = 3309;
    let mut segments: Vec<String> = base.split('.').map(str::to_owned).collect();
    let mut signature = base64::decode(&segments[2]);
    for edit in array(edits) {
        let edit = array(edit);
        let bytes = |value: &JsValue| hex::decode(text(value)).unwrap();
        match text(&edit[0]) {
            "segment" => segments[number(&edit[1]) as usize] = text(&edit[2]).to_owned(),
            "flip" => {
                signature[number(&edit[1]) as usize] ^= 1;
                segments[2] = base64::encode_url(&signature);
            }
            "ecdsa" => {
                let composite = [&signature[..MLDSA_SIGNATURE_BYTES], &bytes(&edit[1])].concat();
                segments[2] = base64::encode_url(composite);
            }
            _ => segments[2] = base64::encode_url(bytes(&edit[1])),
        }
    }
    segments.join(".")
}

#[test]
fn rejects_tampered_tokens() {
    let vectors = Vectors::load();
    let bases = array(vectors.get("bases"));
    let options = || JwtVerifyOptions { audience: Some("web".into()), subject: None };
    for [base, edits, verified, decoded] in rows(vectors.get("edited")) {
        let token = edited(text(&bases[number(base) as usize]), edits);
        vectors.assert_checks("both", &token, options(), verified, decoded);
    }
    for [name, base, verified, decoded] in rows(vectors.get("foreign")) {
        let token = text(&bases[number(base) as usize]);
        vectors.assert_checks(text(name), token, JwtVerifyOptions::default(), verified, decoded);
    }
}

#[test]
fn verifies_the_draft_vector() {
    let path =
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../hybridjwt/testdata/draft-ietf-jose-pq-composite-sigs-07.json");
    let vector = json_parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    let public_key = base64::decode(text(vector.get("jwk").unwrap().get("pub").unwrap()));
    let key = HybridPublicKey::from_bytes(&public_key).unwrap();
    let (signing_input, signature) = text(vector.get("jws").unwrap()).rsplit_once('.').unwrap();
    let mut signature = base64::decode(signature);
    assert!(key.verify(signing_input, &signature));
    signature[0] ^= 1;
    assert!(!key.verify(signing_input, &signature));
}

#[test]
fn generates_usable_jwks() {
    let world = World::at(0);
    let jwks = generate_hybrid_jwks(world.as_ref()).unwrap();
    let key = parse_hybrid_private_jwk(&jwks.private_jwk).unwrap();
    assert!(key.public_key().verify("a.b", &key.sign("a.b").unwrap()));
    let private = json_parse(&jwks.private_jwk).unwrap();
    let public = json_parse(&jwks.public_jwk).unwrap();
    assert_eq!(
        private.as_object().unwrap().iter().map(|(key, _)| key).collect::<Vec<_>>(),
        ["kty", "alg", "pub", "priv"]
    );
    assert_eq!(public.as_object().unwrap().iter().map(|(key, _)| key).collect::<Vec<_>>(), ["kty", "alg", "pub"]);
    assert_eq!(private.get("pub"), public.get("pub"));
    assert!(!jwks.public_jwk.contains("priv"));
}
