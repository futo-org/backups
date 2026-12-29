use hkdf::Hkdf;
use sha2::Sha256;

pub const MASTER_KEY_HEX_LENGTH: usize = 64;

pub fn derive_encryption_key(master_key: &[u8], info: &str) -> [u8; 32] {
    let mut derived = [0; 32];
    Hkdf::<Sha256>::new(Some(&[0; 32]), master_key)
        .expand(info.as_bytes(), &mut derived)
        .expect("32 bytes are within the HKDF-SHA256 output limit");
    derived
}

pub fn is_valid_master_key(hex: &str) -> bool {
    hex.len() == MASTER_KEY_HEX_LENGTH && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub fn repository_password(master_key: &str, repository_id: &str) -> String {
    hex::encode(derive_encryption_key(&decode_hex(master_key), &format!("repository-{repository_id}")))
}

fn decode_hex(text: &str) -> Vec<u8> {
    let digit = |byte: u8| char::from(byte).to_digit(16);
    text.as_bytes()
        .as_chunks()
        .0
        .iter()
        .map_while(|[high, low]| Some((digit(*high)? << 4 | digit(*low)?) as u8))
        .collect()
}
