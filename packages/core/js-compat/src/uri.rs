use std::borrow::Cow;

use crate::JsError;

const HEX: &[u8; 16] = b"0123456789ABCDEF";

pub(crate) fn escape_into(out: &mut String, byte: u8) {
    out.push('%');
    out.push(char::from(HEX[usize::from(byte >> 4)]));
    out.push(char::from(HEX[usize::from(byte & 15)]));
}

pub fn encode_uri_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(char::from(byte));
        } else {
            escape_into(&mut out, byte);
        }
    }
    out
}

pub fn decode_uri_component(text: &str) -> Result<Cow<'_, str>, JsError> {
    if !text.contains('%') {
        return Ok(Cow::Borrowed(text));
    }
    let malformed = || JsError::new("URIError", "URI malformed");
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            out.push(escaped_byte(bytes, at).ok_or_else(malformed)?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    let decoded = String::from_utf8(out).map_err(|_| malformed())?;
    Ok(Cow::Owned(decoded))
}

pub(crate) fn escaped_byte(bytes: &[u8], at: usize) -> Option<u8> {
    let digit = |index: usize| bytes.get(index).and_then(|byte| char::from(*byte).to_digit(16));
    if bytes.get(at) != Some(&b'%') {
        return None;
    }
    Some((digit(at + 1)? << 4 | digit(at + 2)?) as u8)
}

/// The `encodeurl` package, which Express applies to `Location`. Complete escapes are kept; the characters
/// after an incomplete one are escaped with it, even those that are otherwise left alone.
pub fn encode_url(url: &str) -> String {
    let mut out = String::with_capacity(url.len());
    let mut rest = url;
    while let Some(character) = rest.chars().next() {
        let taken = match character {
            '%' => incomplete_escape(rest),
            '!' | '#'..=';' | '=' | '?'..='_' | 'a'..='z' | '|' | '~' => 0,
            _ => character.len_utf8(),
        };
        if taken == 0 {
            out.push(character);
            rest = &rest[character.len_utf8()..];
        } else {
            encode_uri_into(&mut out, &rest[..taken]);
            rest = &rest[taken..];
        }
    }
    out
}

fn incomplete_escape(text: &str) -> usize {
    let mut characters = text.char_indices().skip(1);
    match characters.next() {
        None => 1,
        Some((index, first)) if !first.is_ascii_hexdigit() => index + first.len_utf8(),
        Some(_) => match characters.next() {
            Some((index, second)) if !second.is_ascii_hexdigit() => index + second.len_utf8(),
            _ => 0,
        },
    }
}

fn encode_uri_into(out: &mut String, text: &str) {
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b";,/?:@&=+$-_.!~*'()#".contains(&byte) {
            out.push(char::from(byte));
        } else {
            escape_into(out, byte);
        }
    }
}
