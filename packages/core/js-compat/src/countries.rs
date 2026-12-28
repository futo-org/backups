use std::borrow::Cow;

use crate::JsError;
use crate::tables::{REGION_ALIASES, REGION_NAMES};

fn is_region(code: &str) -> bool {
    (code.len() == 2 && code.bytes().all(|byte| byte.is_ascii_alphabetic()))
        || (code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_digit()))
}

fn is_script_or_variant(subtag: &str) -> bool {
    let alphanumeric = subtag.bytes().all(|byte| byte.is_ascii_alphanumeric());
    match subtag.len() {
        4 => {
            alphanumeric
                && (subtag.bytes().all(|byte| byte.is_ascii_alphabetic()) || subtag.as_bytes()[0].is_ascii_digit())
        }
        5..=8 => alphanumeric,
        _ => false,
    }
}

/// `` new Intl.Locale(`und-${code}`).region `` for a single subtag, with retired codes replaced.
pub fn locale_region(code: &str) -> Result<Option<Cow<'static, str>>, JsError> {
    if is_region(code) {
        let code = code.to_ascii_uppercase();
        return Ok(Some(match REGION_ALIASES.binary_search_by_key(&code.as_str(), |(from, _)| from) {
            Ok(index) => Cow::Borrowed(REGION_ALIASES[index].1),
            Err(_) => Cow::Owned(code),
        }));
    }
    if is_script_or_variant(code) {
        return Ok(None);
    }
    Err(JsError::range("Incorrect locale information provided"))
}

/// `new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }).of(code)`.
pub fn region_name(code: &str) -> Result<Option<&'static str>, JsError> {
    if !is_region(code) {
        return Err(JsError::range("invalid_argument"));
    }
    Ok(REGION_NAMES.binary_search_by_key(&code, |(code, _)| code).ok().map(|index| REGION_NAMES[index].1))
}
