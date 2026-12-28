#![allow(clippy::disallowed_methods)]
#![cfg(feature = "server")]

mod support;

use backups_shared::jwt::{
    HybridPublicKey, JwtDuration, JwtKeys, JwtRepository, JwtSignOptions, JwtVerifyOptions, generate_hybrid_jwks,
};
use js_compat::{JsObject, JsValue, base64, json_parse};
use support::world::World;
use support::{array, fixture, json, number, rows, text};

fn exchange_file(name: &str) -> std::path::PathBuf {
    std::path::Path::new(&std::env::var("CROSS_JWT_DIRECTORY").unwrap()).join(name)
}

fn read(name: &str) -> JsValue {
    json_parse(&std::fs::read_to_string(exchange_file(name)).unwrap()).unwrap()
}

fn tampered(token: &str, index: usize) -> String {
    let (signing_input, signature) = token.rsplit_once('.').unwrap();
    let mut signature = base64::decode(signature);
    let position = (index * 131) % signature.len();
    signature[position] ^= 1 << (index % 8);
    format!("{signing_input}.{}", base64::encode_url(signature))
}

#[test]
#[ignore = "run by tests/generators/cross-jwt/run.sh"]
fn mint() {
    let vectors = fixture("jwt.json");
    let world = World::at(number(vectors.get("now").unwrap()) as i64);
    let es256 = text(vectors.get("keys").unwrap().get("es256").unwrap());
    let jwks = generate_hybrid_jwks(world.as_ref()).unwrap();
    let mut tokens = Vec::new();
    for algorithm in ["es256", "hybrid"] {
        let keys = JwtKeys {
            es256_private_key: (algorithm == "es256").then(|| es256.to_owned()),
            hybrid_private_key: (algorithm == "hybrid").then(|| jwks.private_jwk.clone()),
            expires_in: JwtDuration::Text("1h".into()),
        };
        let repository = JwtRepository::new(world.ctx(), keys).unwrap();
        for index in 0..100 {
            let payload = JsObject::new().with("index", index).with("text", "é漢😀".repeat(index as usize));
            let options =
                JwtSignOptions { audience: Some("web".into()), subject: Some("ann".into()), expires_in: None };
            let token = repository.sign(payload, options).unwrap();
            let altered = tampered(&token, index as usize);
            assert!(repository.verify(&token, JwtVerifyOptions::default()).is_ok());
            assert!(repository.verify(&altered, JwtVerifyOptions::default()).is_err());
            tokens.push(vec![JsValue::from(algorithm), token.into(), altered.into()]);
        }
    }
    let minted = JsObject::new()
        .with("now", number(vectors.get("now").unwrap()))
        .with("es256", es256)
        .with("privateJwk", jwks.private_jwk)
        .with("publicJwk", jwks.public_jwk)
        .with("tokens", tokens);
    std::fs::write(exchange_file("rust.json"), json(&minted.into())).unwrap();
}

#[test]
#[ignore = "run by tests/generators/cross-jwt/run.sh"]
fn verify_foreign() {
    let go = read("go.json");
    let jwk = json_parse(text(go.get("publicJwk").unwrap())).unwrap();
    let key = HybridPublicKey::from_bytes(&base64::decode(text(jwk.get("pub").unwrap()))).unwrap();
    let is_valid = |token: &str| {
        let (signing_input, signature) = token.rsplit_once('.').unwrap();
        key.verify(signing_input, &base64::decode(signature))
    };
    let tokens = array(go.get("tokens").unwrap());
    for (index, token) in tokens.iter().enumerate() {
        assert!(is_valid(text(token)));
        assert!(!is_valid(&tampered(text(token), index)));
    }

    let node = read("node.json");
    let world = World::at(number(node.get("now").unwrap()) as i64);
    let keys = JwtKeys {
        es256_private_key: Some(text(node.get("es256").unwrap()).to_owned()),
        hybrid_private_key: Some(text(node.get("privateJwk").unwrap()).to_owned()),
        expires_in: JwtDuration::Seconds(1.0),
    };
    let repository = JwtRepository::new(world.ctx(), keys).unwrap();
    let mut count = 0;
    for ([token, claims], index) in rows(node.get("tokens").unwrap()).zip(0..) {
        let options = || JwtVerifyOptions { audience: Some("web".into()), subject: Some("ann".into()) };
        assert_eq!(json(&repository.verify(text(token), options()).unwrap().into()), json(claims));
        let error = repository.verify(&tampered(text(token), index), options()).unwrap_err();
        assert_eq!(error.message(), "Invalid signature");
        count += 1;
    }
    println!("Rust verified {} Go tokens and {count} TypeScript tokens, and rejected each one tampered", tokens.len());
}
