use backups_shared::jwt::{JwtKeys, JwtRepository, JwtSignOptions, JwtVerifyOptions};
use component::{Ctx, Result, component};
use js_compat::JsObject;

#[component]
pub struct ResticJwtRepository {
    jwt: JwtRepository,
}

#[component]
impl ResticJwtRepository {
    pub fn new(ctx: Ctx, keys: JwtKeys) -> Result<Self> {
        Ok(Self { jwt: JwtRepository::new(ctx, keys)? })
    }

    pub fn is_configured(&self) -> bool {
        self.jwt.is_configured()
    }

    pub fn sign(&self, payload: JsObject, #[js(optional)] options: Option<JwtSignOptions>) -> Result<String> {
        self.jwt.sign(payload, options.unwrap_or_default())
    }

    pub fn verify(&self, token: &str, options: JwtVerifyOptions) -> Result<JsObject> {
        self.jwt.verify(token, options)
    }

    pub fn decode(&self, token: &str) -> Result<JsObject> {
        self.jwt.decode(token)
    }
}
