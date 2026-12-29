use js_compat::utf16::is_js_space;
use js_compat::{JsObject, JsValue};

/// The challenges of a `WWW-Authenticate` header, or `None` when it is malformed.
pub fn parse_challenges(header: &str) -> Option<Vec<JsValue>> {
    let mut challenges = Vec::new();
    let mut rest = header;
    while !rest.is_empty() {
        let (scheme, after_scheme) = token(skip_separators(rest))?;
        if !after_scheme.is_empty() && !after_scheme.starts_with(is_separator) {
            return None;
        }
        let mut parameters = JsObject::new();
        let mut token68 = None;
        rest = after_scheme;
        if after_scheme.starts_with(is_js_space) {
            rest = after_scheme.trim_start_matches(is_js_space);
            while !rest.is_empty() {
                if let Some((key, value, after)) = parameter(rest) {
                    parameters.insert(key.to_ascii_lowercase(), value);
                    rest = after;
                    continue;
                }
                let (value, after) = parse_token68(rest)?;
                if parameters.is_empty() {
                    token68 = Some(value);
                    rest = after;
                }
                break;
            }
        }
        let mut challenge = JsObject::new().with("scheme", scheme.to_ascii_lowercase()).with("parameters", parameters);
        if let Some(token68) = token68 {
            challenge.insert("token68", token68);
        }
        challenges.push(challenge.into());
    }
    Some(challenges).filter(|challenges| !challenges.is_empty())
}

fn is_separator(character: char) -> bool {
    character == ',' || is_js_space(character)
}

fn skip_separators(text: &str) -> &str {
    text.trim_start_matches(is_separator)
}

fn is_token(character: char) -> bool {
    character.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(character)
}

fn token(text: &str) -> Option<(&str, &str)> {
    let end = text.find(|character| !is_token(character)).unwrap_or(text.len());
    (end > 0).then(|| text.split_at(end))
}

fn parameter(text: &str) -> Option<(&str, String, &str)> {
    let (key, after) = token(skip_separators(text))?;
    let value = after.trim_start_matches(is_js_space).strip_prefix('=')?.trim_start_matches(is_js_space);
    let (value, rest) = match value.strip_prefix('"') {
        Some(quoted) => quoted_string(quoted)?,
        None => token(value).map(|(value, rest)| (value.to_owned(), rest))?,
    };
    Some((key, value, skip_separators(rest)))
}

fn quoted_string(text: &str) -> Option<(String, &str)> {
    let mut value = String::new();
    let mut characters = text.char_indices();
    while let Some((index, character)) = characters.next() {
        match character {
            '"' => return Some((value, &text[index + 1..])),
            '\\' => value.push(characters.next()?.1),
            other => value.push(other),
        }
    }
    None
}

fn parse_token68(text: &str) -> Option<(&str, &str)> {
    let is_digit = |character: char| character.is_ascii_alphanumeric() || "-._~+/".contains(character);
    let digits = text.find(|character| !is_digit(character)).unwrap_or(text.len());
    let padding = text[digits..].bytes().take(2).take_while(|byte| *byte == b'=').count();
    let (value, after) = text.split_at(digits + padding);
    if digits == 0 {
        return None;
    }
    let mut characters = after.chars();
    match characters.next() {
        None => Some((value, "")),
        Some(separator) if is_separator(separator) => Some((value, characters.as_str())),
        Some(_) => None,
    }
}
