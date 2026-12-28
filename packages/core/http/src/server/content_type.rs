use std::collections::BTreeMap;
use std::fmt::{self, Display, Formatter};

/// A `Content-Type` that the `content-type` package accepts.
pub struct ContentType {
    pub media_type: String,
    parameters: BTreeMap<String, String>,
}

impl ContentType {
    pub fn new(media_type: &str) -> Self {
        Self { media_type: media_type.to_owned(), parameters: BTreeMap::new() }
    }

    pub fn charset(&self) -> Option<String> {
        self.parameters.get("charset").map(|charset| charset.to_lowercase()).filter(|charset| !charset.is_empty())
    }

    pub fn with_charset(mut self, charset: &str) -> Self {
        self.parameters.insert("charset".to_owned(), charset.to_owned());
        self
    }
}

impl Display for ContentType {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.media_type)?;
        self.parameters.iter().try_for_each(|(name, value)| match is_token(value) {
            true => write!(formatter, "; {name}={value}"),
            false => write!(formatter, "; {name}=\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\"")),
        })
    }
}

fn is_token(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+.^_`|~-".contains(&byte))
}

fn quoted(text: &str) -> Option<(String, &str)> {
    let mut value = String::new();
    let mut characters = text.char_indices();
    while let Some((index, character)) = characters.next() {
        match character {
            '"' => return Some((value, &text[index + 1..])),
            '\\' => value.push(characters.next()?.1),
            ' '..='~' | '\u{80}'..='\u{ff}' => value.push(character),
            _ => return None,
        }
    }
    None
}

fn parameter(text: &str) -> Option<(&str, String, &str)> {
    let (key, rest) = text.trim_start_matches(' ').split_once('=')?;
    let rest = rest.trim_start_matches(' ');
    let (value, rest) = match rest.strip_prefix('"') {
        Some(rest) => quoted(rest)?,
        None => {
            let end = rest.find([';', ' ']).unwrap_or(rest.len());
            is_token(&rest[..end]).then(|| (rest[..end].to_owned(), &rest[end..]))?
        }
    };
    let key = key.trim_end_matches(' ');
    let rest = rest.trim_start_matches(' ');
    (is_token(key) && (rest.is_empty() || rest.starts_with(';'))).then_some((key, value, rest))
}

pub fn parse(header: &str) -> Option<ContentType> {
    let (media_type, mut rest) = header.split_at(header.find(';').unwrap_or(header.len()));
    let media_type = js_compat::trim(media_type).to_ascii_lowercase();
    media_type.split_once('/').filter(|(kind, subtype)| is_token(kind) && is_token(subtype))?;
    let mut parsed = ContentType::new(&media_type);
    while let Some(next) = rest.strip_prefix(';') {
        let (key, value, after) = parameter(next)?;
        parsed.parameters.insert(key.to_ascii_lowercase(), value);
        rest = after;
    }
    Some(parsed)
}
