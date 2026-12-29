use component::{Ctx, Error, Result};
use http::HeaderName;
use http_server::server::Request;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::env::ApiEnv;

pub const INTERNAL_SECRET_HEADER: HeaderName = HeaderName::from_static("x-internal-secret");

pub struct InternalGuard {
    ctx: Ctx,
}

fn digest(value: &str) -> [u8; 32] {
    Sha256::digest(value).into()
}

impl InternalGuard {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx }
    }

    pub fn can_activate(&self, request: &Request) -> Result<()> {
        let expected = ApiEnv::new(&self.ctx).internal_secret();
        let secret = request.header(&INTERNAL_SECRET_HEADER).filter(|_| !expected.is_empty());
        match secret {
            Some(secret) if digest(&secret).ct_eq(&digest(&expected)).into() => Ok(()),
            _ => Err(Error::unauthorized()),
        }
    }
}
