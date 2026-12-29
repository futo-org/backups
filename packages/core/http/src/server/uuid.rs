use component::{Error, Result};

/// `ParseUUIDPipe` with its default options.
pub fn parse_uuid(value: &str) -> Result<&str> {
    let is_uuid = is_layout(value) && (is_versioned(value.as_bytes()) || is_nil_or_max(value));
    is_uuid.then_some(value).ok_or_else(|| Error::bad_request("Validation failed (uuid is expected)"))
}

fn is_layout(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn is_versioned(value: &[u8]) -> bool {
    matches!(value[14], b'1'..=b'8') && matches!(value[19].to_ascii_lowercase(), b'8' | b'9' | b'a' | b'b')
}

fn is_nil_or_max(value: &str) -> bool {
    let is_all = |digit: u8| value.bytes().all(|byte| byte == b'-' || byte.to_ascii_lowercase() == digit);
    is_all(b'0') || is_all(b'f')
}
