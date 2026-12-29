use component::{Ctx, component};
use sha2::{Digest, Sha256};

#[component]
pub struct CryptoRepository {
    ctx: Ctx,
}

#[component]
impl CryptoRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx }
    }

    pub fn random_hex(&self, bytes: u32) -> String {
        let mut random = vec![0; bytes as usize];
        self.ctx.random.fill(&mut random);
        hex::encode(random)
    }

    pub fn sha256_hex(&self, value: &str) -> String {
        hex::encode(Sha256::digest(value))
    }
}
