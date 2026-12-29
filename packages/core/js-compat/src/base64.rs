use base64::Engine;
use base64::alphabet::URL_SAFE;
use base64::engine::general_purpose::{GeneralPurpose, STANDARD, URL_SAFE_NO_PAD};
use base64::engine::{DecodePaddingMode, GeneralPurposeConfig};

use crate::JsError;

pub fn encode(bytes: impl AsRef<[u8]>) -> String {
    STANDARD.encode(bytes)
}

pub fn encode_url(bytes: impl AsRef<[u8]>) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

const LOOSE_URL_SAFE: GeneralPurpose = GeneralPurpose::new(
    &URL_SAFE,
    GeneralPurposeConfig::new()
        .with_decode_allow_trailing_bits(true)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

/// `Uint8Array.fromBase64(text, { alphabet: 'base64url' })`
pub fn from_base64_url(text: &str) -> Result<Vec<u8>, JsError> {
    const UNKNOWN: &str = "Found a character that cannot be part of a valid base64 string.";
    const UNFINISHED: &str = "The base64 input terminates with a single character, excluding padding (=).";
    let digits: Vec<_> = text.bytes().filter(|byte| !matches!(byte, b' ' | b'\t' | b'\n' | 0x0c | b'\r')).collect();
    let is_digit = |byte: &u8| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_');
    let count = digits.iter().take_while(|byte| is_digit(byte)).count();
    let (data, padding) = digits.split_at(count);
    let is_padding = padding.iter().all(|byte| *byte == b'=');
    match (count % 4, padding.len()) {
        (1, 0..=2) if is_padding => Err(JsError::syntax(UNFINISHED)),
        (2 | 3, length) if is_padding && length > 0 && (count + length) % 4 != 0 => Err(JsError::syntax(UNKNOWN)),
        (0, 1..) | (1, _) => Err(JsError::syntax(UNKNOWN)),
        _ if !is_padding => Err(JsError::syntax(UNKNOWN)),
        _ => LOOSE_URL_SAFE.decode(data).map_err(|_| JsError::syntax(UNKNOWN)),
    }
}

const INVALID: u8 = 0xff;

const VALUES: [u8; 256] = {
    let mut values = [INVALID; 256];
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut index = 0;
    while index < alphabet.len() {
        values[alphabet[index] as usize] = index as u8;
        index += 1;
    }
    values[b'-' as usize] = 62;
    values[b'_' as usize] = 63;
    values
};

/// `Buffer.from(text, 'base64')` and `'base64url'`: both alphabets, invalid characters are
/// skipped and the first `=` ends the data.
pub fn decode(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3 + 2);
    let mut buffer = 0u32;
    let mut bits = 0;
    for byte in text.bytes() {
        if byte == b'=' {
            break;
        }
        let value = VALUES[usize::from(byte)];
        if value == INVALID {
            continue;
        }
        buffer = buffer << 6 | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::from_base64_url;

    #[test]
    fn base64_url_is_strict_about_characters_and_padding_only() {
        let accepted: [(&str, &[u8]); 6] =
            [("", b""), ("YQ", b"a"), ("YR", b"a"), ("YQ==", b"a"), (" Y\nW\tI = ", b"ab"), ("-_8", &[0xfb, 0xff])];
        for (text, bytes) in accepted {
            assert_eq!(from_base64_url(text).as_deref(), Ok(bytes), "{text:?}");
        }
        for text in ["YQ=", "Y=Q=", "+/8", "YWI==", "=", "====", "YQ==YQ==", "Y===", "YQ\u{b}", "Yé"] {
            let error = from_base64_url(text).expect_err(text);
            assert_eq!(error.message, "Found a character that cannot be part of a valid base64 string.", "{text:?}");
        }
        for text in ["Y", "Y=", "Y==", "YWJjY", " Y "] {
            let error = from_base64_url(text).expect_err(text);
            let message = "The base64 input terminates with a single character, excluding padding (=).";
            assert_eq!(error.message, message, "{text:?}");
        }
    }
}
