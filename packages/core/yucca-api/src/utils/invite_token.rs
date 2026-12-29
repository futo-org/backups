use component::{Ctx, js_function};
use js_compat::base64;

#[js_function]
pub fn generate_invite_token(ctx: &Ctx) -> String {
    let mut bytes = [0; 18];
    ctx.random.fill(&mut bytes);
    base64::encode_url(bytes)
}
