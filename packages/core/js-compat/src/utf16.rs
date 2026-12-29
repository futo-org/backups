use std::borrow::Cow;
use std::cmp::Ordering;

pub fn is_js_space(character: char) -> bool {
    matches!(
        character,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

pub fn trim_start(text: &str) -> &str {
    text.trim_start_matches(is_js_space)
}

pub fn trim_end(text: &str) -> &str {
    text.trim_end_matches(is_js_space)
}

/// The order of `Array.prototype.sort` and `<`, by code unit.
pub fn compare(left: &str, right: &str) -> Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

pub fn len(text: &str) -> usize {
    text.bytes().map(|byte| usize::from(byte & 0xc0 != 0x80) + usize::from(byte >= 0xf0)).sum()
}

enum Boundary {
    At(usize),
    Inside { start: usize, end: usize },
}

fn boundary(text: &str, units: usize) -> Boundary {
    if text.is_ascii() {
        return Boundary::At(units.min(text.len()));
    }
    let mut seen = 0;
    for (index, character) in text.char_indices() {
        if seen == units {
            return Boundary::At(index);
        }
        seen += character.len_utf16();
        if seen > units {
            return Boundary::Inside { start: index, end: index + character.len_utf8() };
        }
    }
    Boundary::At(text.len())
}

/// Half a surrogate pair at either edge becomes U+FFFD.
pub fn substring(text: &str, from: usize, to: usize) -> Cow<'_, str> {
    if from >= to {
        return Cow::Borrowed("");
    }
    let (split_start, start) = match boundary(text, from) {
        Boundary::At(index) => (false, index),
        Boundary::Inside { end, .. } => (true, end),
    };
    let (split_end, end) = match boundary(text, to) {
        Boundary::At(index) => (false, index),
        Boundary::Inside { start, .. } => (true, start),
    };
    let middle = text.get(start..end).unwrap_or_default();
    if !split_start && !split_end {
        return Cow::Borrowed(middle);
    }
    let mut out = String::with_capacity(middle.len() + 6);
    if split_start {
        out.push('\u{fffd}');
    }
    out.push_str(middle);
    if split_end {
        out.push('\u{fffd}');
    }
    Cow::Owned(out)
}

pub fn slice(text: &str, start: i64, end: Option<i64>) -> Cow<'_, str> {
    let relative = |index: i64| match usize::try_from(index) {
        Ok(index) => index,
        Err(_) => len(text).saturating_sub(usize::try_from(index.unsigned_abs()).unwrap_or(usize::MAX)),
    };
    substring(text, relative(start), end.map_or(usize::MAX, relative))
}

pub fn truncate(text: &str, units: usize) -> Cow<'_, str> {
    substring(text, 0, units)
}

/// Characters that got a case mapping in Unicode 18, which Rust has and Node 26 does not.
fn is_cased_since_unicode_18(character: char) -> bool {
    matches!(
        character,
        '\u{277}'
            | '\u{27c}'
            | '\u{a7dd}'
            | '\u{a7e2}'
            | '\u{ab4b}'
            | '\u{ab4c}'
            | '\u{ab6c}'
            | '\u{ab6d}'
            | '\u{1df40}'..='\u{1df95}'
    )
}

fn map_case(text: &str, map: impl Fn(&str) -> String) -> String {
    if !text.contains(is_cased_since_unicode_18) {
        return map(text);
    }
    let mut out = String::with_capacity(text.len());
    for part in text.split_inclusive(is_cased_since_unicode_18) {
        let mapped = part.trim_end_matches(is_cased_since_unicode_18);
        out.push_str(&map(mapped));
        out.push_str(&part[mapped.len()..]);
    }
    out
}

pub fn to_upper_case(text: &str) -> String {
    map_case(text, str::to_uppercase)
}

pub fn to_lower_case(text: &str) -> String {
    map_case(text, str::to_lowercase)
}

pub(crate) fn offset(text: &str, byte: usize) -> usize {
    len(&text[..byte])
}
