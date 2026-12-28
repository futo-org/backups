use std::borrow::Cow;

pub fn is_space(character: char) -> bool {
    character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}')
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

pub fn utf16_len(text: &str) -> usize {
    if text.is_ascii() { text.len() } else { text.chars().map(char::len_utf16).sum() }
}

fn unit_offset(text: &str, units: usize) -> (usize, bool) {
    let mut seen = 0;
    for (offset, character) in text.char_indices() {
        if seen >= units {
            return (offset, false);
        }
        seen += character.len_utf16();
        if seen > units {
            return (offset, true);
        }
    }
    (text.len(), false)
}

pub fn skip_units(text: &str, units: usize) -> &str {
    &text[unit_offset(text, units).0..]
}

pub fn take_units(text: &str, units: usize) -> &str {
    &text[..unit_offset(text, units).0]
}

pub fn drop_last_units(text: &str, units: usize) -> &str {
    take_units(text, utf16_len(text).saturating_sub(units))
}

pub fn substring_with_replacement(text: &str, units: usize) -> Cow<'_, str> {
    match unit_offset(text, units) {
        (offset, false) => Cow::Borrowed(&text[..offset]),
        (offset, true) => Cow::Owned(format!("{}\u{fffd}", &text[..offset])),
    }
}

// Rust's tables are Unicode 18; Node 26 maps case with Unicode 17, which lacks these pairs.
fn gained_case_mapping_after_unicode_17(character: char) -> bool {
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

fn map_case(text: &str, convert: fn(&str) -> String) -> String {
    if !text.contains(gained_case_mapping_after_unicode_17) {
        return convert(text);
    }
    text.split_inclusive(gained_case_mapping_after_unicode_17).fold(
        String::with_capacity(text.len()),
        |mut out, part| {
            match part.char_indices().next_back() {
                Some((offset, last)) if gained_case_mapping_after_unicode_17(last) => {
                    out.push_str(&convert(&part[..offset]));
                    out.push(last);
                }
                _ => out.push_str(&convert(part)),
            }
            out
        },
    )
}

pub fn to_uppercase(text: &str) -> String {
    map_case(text, str::to_uppercase)
}

pub fn to_lowercase(text: &str) -> String {
    map_case(text, str::to_lowercase)
}

#[cfg(test)]
mod tests {
    use sha2::{Digest, Sha256};

    use super::{to_lowercase, to_uppercase};

    #[test]
    fn case_mapping_equals_node_for_every_character() {
        let digest = |convert: fn(&str) -> String| {
            let mapped: Vec<_> =
                ('\0'..=char::MAX).map(|character| convert(character.encode_utf8(&mut [0; 4]))).collect();
            hex::encode(&Sha256::digest(mapped.join("\n"))[..8])
        };
        let expected: [String; 2] = serde_json::from_str(include_str!("../tests/fixtures/case-mapping.json")).unwrap();
        assert_eq!([digest(to_uppercase), digest(to_lowercase)], expected);
    }
}
