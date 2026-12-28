use component::{Ctx, js_function};

/// Crockford base32: without I, L, O and U, a code is unambiguous when read aloud.
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH: usize = 10;

#[js_function]
pub fn generate_invite_code(ctx: &Ctx) -> String {
    let mut bytes = [0; CODE_LENGTH];
    ctx.random.fill(&mut bytes);
    bytes.iter().map(|byte| char::from(ALPHABET[usize::from(*byte) % ALPHABET.len()])).collect()
}
