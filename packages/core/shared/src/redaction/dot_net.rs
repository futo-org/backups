use std::collections::HashSet;
use std::fmt::{self, Write};

use serde::Deserializer;
use serde::de::{Error, MapAccess, Visitor};
use serde_json::value::RawValue;

use super::{PATH_FIELDS, PathRedactor};

const MAX_DEPTH: usize = 64;

struct Entries<'a>(Vec<(String, &'a RawValue)>);

impl<'de: 'a, 'a> serde::Deserialize<'de> for Entries<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct EntriesVisitor;

        impl<'de> Visitor<'de> for EntriesVisitor {
            type Value = Vec<(String, &'de RawValue)>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut entries = Vec::new();
                while let Some(entry) = map.next_entry()? {
                    entries.push(entry);
                }
                let names: HashSet<&str> = entries.iter().map(|(name, _): &(String, _)| name.as_str()).collect();
                if names.len() < entries.len() {
                    return Err(A::Error::custom("duplicate property"));
                }
                Ok(entries)
            }
        }

        deserializer.deserialize_map(EntriesVisitor).map(Self)
    }
}

pub(super) fn redact_json(redactor: &PathRedactor, line: &str) -> Option<String> {
    let mut out = String::with_capacity(line.len());
    let value = serde_json::from_str(line).ok()?;
    redact(redactor, value, false, MAX_DEPTH, &mut out)?;
    Some(out)
}

fn redact(
    redactor: &PathRedactor,
    value: &RawValue,
    is_path: bool,
    remaining_depth: usize,
    out: &mut String,
) -> Option<()> {
    let json = value.get();
    match json.as_bytes().first()? {
        b'"' => {
            let text: String = serde_json::from_str(json).ok()?;
            write_string(out, &redactor.redact_string(&text, is_path));
        }
        b'[' => {
            let remaining_depth = remaining_depth.checked_sub(1)?;
            let items: Vec<&RawValue> = serde_json::from_str(json).ok()?;
            write_list(out, ['[', ']'], items, |out, item| redact(redactor, item, is_path, remaining_depth, out))?;
        }
        b'{' => {
            let remaining_depth = remaining_depth.checked_sub(1)?;
            let Entries(entries) = serde_json::from_str(json).ok()?;
            write_list(out, ['{', '}'], entries, |out, (name, item)| {
                write_string(out, &name);
                out.push(':');
                redact(redactor, item, PATH_FIELDS.contains(&name.as_str()), remaining_depth, out)
            })?;
        }
        _ => out.push_str(json),
    }
    Some(())
}

fn write_list<T>(
    out: &mut String,
    [open, close]: [char; 2],
    items: Vec<T>,
    mut write: impl FnMut(&mut String, T) -> Option<()>,
) -> Option<()> {
    out.push(open);
    for (index, item) in items.into_iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        write(out, item)?;
    }
    out.push(close);
    Some(())
}

fn write_string(out: &mut String, text: &str) {
    out.push('"');
    for character in text.chars() {
        match character {
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\\' => out.push_str("\\\\"),
            '"' | '&' | '\'' | '+' | '<' | '>' | '`' => write_unicode_escape(out, character),
            ' '..='~' => out.push(character),
            _ => write_unicode_escape(out, character),
        }
    }
    out.push('"');
}

fn write_unicode_escape(out: &mut String, character: char) {
    for unit in character.encode_utf16(&mut [0; 2]) {
        write!(out, "\\u{unit:04X}").expect("writing to a string cannot fail");
    }
}
