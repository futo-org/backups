use component::{Ctx, Result, js_function};
use js_compat::urls::JsUrl;

use crate::env::Env;
use crate::utils::js::join_url;

/// Crockford base32: without I, L, O and U, a code is unambiguous when read aloud.
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH: usize = 10;

#[js_function]
pub fn generate_invite_code(ctx: &Ctx) -> String {
    let mut bytes = [0; CODE_LENGTH];
    ctx.random.fill(&mut bytes);
    bytes.iter().map(|byte| char::from(ALPHABET[usize::from(*byte) % ALPHABET.len()])).collect()
}

pub fn invite_page(ctx: &Ctx) -> Result<JsUrl> {
    join_url(&Env::new(ctx).web_base_url(), "/login/invite")
}

pub fn invite_url(ctx: &Ctx, code: &str) -> Result<String> {
    let mut url = invite_page(ctx)?;
    url.set_search_param("code", code);
    Ok(url.href().to_owned())
}
