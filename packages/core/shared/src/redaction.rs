mod dot_net;

use hmac::{Hmac, KeyInit, Mac};
use js_compat::{JsObject, JsValue, deeper, stringify};
use sha2::Sha256;

use crate::js;

const PATH_FIELDS: [&str; 7] = ["item", "current_files", "path", "paths", "name", "target", "excludes"];
const MAX_EXTENSION_LENGTH: usize = 8;
const DIGEST_BYTES: usize = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum RedactionProfile {
    Sdk,
    Linux,
    Windows,
}

impl RedactionProfile {
    fn path_start(self, text: &[u8]) -> Option<usize> {
        match text {
            [b'/', ..] => Some(1),
            [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic() => Some(3),
            [b'\\', b'\\', ..] if self != Self::Sdk => Some(2),
            _ => None,
        }
    }

    fn is_space(self, character: char) -> bool {
        match self {
            Self::Sdk => js::is_space(character),
            Self::Linux | Self::Windows => character.is_whitespace(),
        }
    }

    fn precedes_path(self, character: char) -> bool {
        matches!(character, '"' | '\'' | '(' | '=' | '[') || self.is_space(character)
    }

    fn extension(self, path: &str) -> &str {
        let path = path.trim_end_matches(['"', '\'', '/', '\\']);
        match self {
            Self::Sdk => posix_extension(path),
            Self::Linux => dot_net_extension(path, &['/']),
            Self::Windows => dot_net_extension(path, &['/', '\\', ':']),
        }
    }
}

fn posix_extension(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rfind('.') {
        None | Some(0) => "",
        Some(1) if name == ".." => "",
        Some(dot) => &name[dot..],
    }
}

fn dot_net_extension<'a>(path: &'a str, separators: &[char]) -> &'a str {
    let name = path.rsplit(separators).next().unwrap_or(path);
    match name.rfind('.') {
        Some(dot) if dot + 1 < name.len() => &name[dot..],
        _ => "",
    }
}

#[derive(Clone)]
pub struct PathRedactor {
    mac: Hmac<Sha256>,
    profile: RedactionProfile,
}

impl PathRedactor {
    pub fn new(key: &[u8], profile: RedactionProfile) -> Self {
        Self { mac: Hmac::new_from_slice(key).expect("HMAC accepts keys of any length"), profile }
    }

    fn push_digest(&self, out: &mut String, path: &str) {
        let digest = self.mac.clone().chain_update(path).finalize().into_bytes();
        out.push_str("<path:");
        out.push_str(&hex::encode(&digest[..DIGEST_BYTES]));
    }

    fn push_placeholder(&self, out: &mut String, path: &str) {
        self.push_digest(out, path);
        let extension = self.profile.extension(path);
        if extension.encode_utf16().count() <= MAX_EXTENSION_LENGTH {
            out.push_str(extension);
        }
        out.push('>');
    }

    pub fn placeholder(&self, path: &str) -> String {
        let mut out = String::with_capacity(28);
        self.push_placeholder(&mut out, path);
        out
    }

    pub fn opaque_placeholder(&self, path: &str) -> String {
        let mut out = String::with_capacity(19);
        self.push_digest(&mut out, path);
        out.push('>');
        out
    }

    fn next_path(&self, text: &str, from: usize) -> Option<(usize, usize)> {
        let mut previous = text[..from].chars().next_back();
        for (offset, character) in text[from..].char_indices() {
            let start = from + offset;
            if previous.is_none_or(|character| self.profile.precedes_path(character))
                && let Some(prefix) = self.profile.path_start(&text.as_bytes()[start..])
            {
                let body = start + prefix;
                return Some((start, text[body..].rfind(": ").map_or(text.len(), |end| body + end)));
            }
            previous = Some(character);
        }
        None
    }

    pub fn redact_text(&self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut copied = 0;
        while let Some((start, end)) = self.next_path(text, copied) {
            out.push_str(&text[copied..start]);
            self.push_placeholder(&mut out, &text[start..end]);
            copied = end;
        }
        out.push_str(&text[copied..]);
        out
    }

    pub fn redact_string(&self, text: &str, is_path: bool) -> String {
        if is_path || self.profile.path_start(text.as_bytes()).is_some() {
            self.placeholder(text)
        } else {
            self.redact_text(text)
        }
    }

    pub fn redact_value(&self, value: JsValue, is_path: bool) -> JsValue {
        match value {
            JsValue::String(text) => self.redact_string(&text, is_path).into(),
            JsValue::Array(mut items) => {
                for item in &mut items {
                    *item = deeper(|| self.redact_value(std::mem::take(item), is_path));
                }
                items.into()
            }
            JsValue::Object(fields) => {
                let mut redacted = JsObject::new();
                for (field, item) in fields.into_entries() {
                    let is_path = PATH_FIELDS.contains(&field.as_str());
                    redacted.insert(field, deeper(|| self.redact_value(item, is_path)));
                }
                redacted.into()
            }
            other => other,
        }
    }

    pub fn redact_line(&self, line: &str) -> String {
        if !line.starts_with(['{', '[']) {
            return self.redact_text(line);
        }
        let redacted = match self.profile {
            RedactionProfile::Sdk => {
                js::json_parse(line).ok().and_then(|value| stringify(&self.redact_value(value, false)))
            }
            RedactionProfile::Linux | RedactionProfile::Windows => dot_net::redact_json(self, line),
        };
        redacted.unwrap_or_else(|| self.redact_text(line))
    }
}

pub fn strip_credentials(text: &str) -> String {
    const SCHEME_END: &str = "://";
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(SCHEME_END) {
        let (before, authority) = rest.split_at(start + SCHEME_END.len());
        out.push_str(before);
        let end = authority.find(|character: char| matches!(character, '/' | '@') || character.is_whitespace());
        rest = match end {
            Some(end @ 1..) if authority.as_bytes()[end] == b'@' => {
                out.push_str("***");
                &authority[end..]
            }
            _ => authority,
        };
    }
    out.push_str(rest);
    out
}
