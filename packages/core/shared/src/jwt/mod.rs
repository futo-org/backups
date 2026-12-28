mod es256;
mod hybrid;
mod repository;

pub use hybrid::{
    HYBRID_ALGORITHM, HybridJwks, HybridPrivateKey, HybridPublicKey, generate_hybrid_jwks, parse_hybrid_private_jwk,
};
pub use repository::{JwtDuration, JwtKeys, JwtRepository, JwtSignOptions, JwtVerifyOptions};

use component::Error;

pub(crate) fn jwt_error(message: impl Into<String>) -> Error {
    Error::new("JwtError", message).with_name("Error")
}

fn crypto_failure<E: std::fmt::Display>(error: E) -> Error {
    Error::plain(error.to_string())
}
