use std::borrow::Cow;

use crate::uri::decode_uri_component;
use crate::{JsObject, JsValue};

const MAX_PAIRS: usize = 1000;

/// Node's `querystring.parse`, which is Express's "simple" query parser. In a request target every byte is
/// one character, as `node:http` decodes it.
pub fn parse_query(query: &str) -> JsObject {
    let mut out = JsObject::new();
    for (key, value) in pairs(query, MAX_PAIRS) {
        match out.get_mut(&key) {
            None => {
                out.insert(key, value);
            }
            Some(JsValue::Array(values)) => values.push(value.into_owned().into()),
            Some(first) => *first = JsValue::Array(vec![std::mem::take(first), value.into_owned().into()]),
        }
    }
    out
}

fn pairs(query: &str, limit: usize) -> impl Iterator<Item = (Cow<'_, str>, Cow<'_, str>)> {
    split_pairs(query, limit)
        .map(|(key, value)| (decode(key, has_escape(key, false)), decode(value, has_escape(value, true))))
}

/// The pairs of a `URLSearchParams`, which decodes like `querystring` but has no limit.
pub(crate) fn search_pairs(query: &str) -> impl Iterator<Item = (Cow<'_, str>, Cow<'_, str>)> {
    split_pairs(query, usize::MAX)
        .map(|(key, value)| (decode(key, has_escape(key, false)), decode(value, has_escape(value, false))))
}

fn split_pairs(query: &str, limit: usize) -> impl Iterator<Item = (&str, &str)> {
    let pairs = query.split('&').take(limit).filter(|pair| !pair.is_empty());
    pairs.map(|pair| pair.split_once('=').unwrap_or((pair, "")))
}

/// Node looks for one `%HH` before it decodes anything. In a value, a `+` inside the escape goes unnoticed.
fn has_escape(text: &str, plus_is_ignored: bool) -> bool {
    let mut matched = 0;
    for byte in text.bytes() {
        matched = match byte {
            b'+' if plus_is_ignored => matched,
            b'%' => 1,
            byte if matched > 0 && byte.is_ascii_hexdigit() => matched + 1,
            _ => 0,
        };
        if matched == 3 {
            return true;
        }
    }
    false
}

fn decode(text: &str, is_encoded: bool) -> Cow<'_, str> {
    if !text.contains(['%', '+']) {
        return Cow::Borrowed(text);
    }
    let spaced = text.replace('+', " ");
    if !is_encoded {
        return Cow::Owned(spaced);
    }
    match decode_uri_component(&spaced) {
        Ok(decoded) => Cow::Owned(decoded.into_owned()),
        Err(_) => Cow::Owned(unescape_lossy(&spaced)),
    }
}

/// `querystring.unescapeBuffer`, which keeps only the low byte of every UTF-16 unit.
fn unescape_lossy(text: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let digit = |at: usize| units.get(at).and_then(|unit| char::from(u8::try_from(*unit).ok()?).to_digit(16));
    let mut out = Vec::with_capacity(units.len());
    let mut at = 0;
    while at < units.len() {
        let escaped = (units[at] == u16::from(b'%')).then(|| Some(digit(at + 1)? << 4 | digit(at + 2)?)).flatten();
        out.push(escaped.map_or(units[at] as u8, |byte| byte as u8));
        at += if escaped.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}
