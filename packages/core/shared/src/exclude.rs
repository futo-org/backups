use std::borrow::Cow;

use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExcludeDialect {
    ScopedGlob,
    Linux,
    Windows,
    MacOs,
}

pub fn escape_exclude_path(path: &str, dialect: ExcludeDialect) -> Cow<'_, str> {
    match dialect {
        ExcludeDialect::ScopedGlob => backslashed(path, r"\*?[]{},"),
        ExcludeDialect::Linux => bracketed(path),
        ExcludeDialect::Windows if path.contains('[') => Cow::Owned(path.replace('[', "[[]")),
        ExcludeDialect::Windows => Cow::Borrowed(path),
        ExcludeDialect::MacOs => escape_whole_characters(path),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum IncludeDialect {
    DotNet,
    MacOs,
}

pub fn literal_child_pattern(name: &str, dialect: IncludeDialect) -> String {
    let escaped = match dialect {
        IncludeDialect::DotNet => bracketed(name),
        IncludeDialect::MacOs => backslashed(name, r"\[]*?"),
    };
    format!("/{escaped}")
}

fn backslashed<'a>(text: &'a str, specials: &str) -> Cow<'a, str> {
    if !text.contains(|character| specials.contains(character)) {
        return Cow::Borrowed(text);
    }
    let mut escaped = String::with_capacity(text.len() + 8);
    for character in text.chars() {
        if specials.contains(character) {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    Cow::Owned(escaped)
}

fn bracketed(text: &str) -> Cow<'_, str> {
    if !text.contains(['[', '*', '?', '\\']) {
        return Cow::Borrowed(text);
    }
    let mut escaped = String::with_capacity(text.len() + 8);
    for character in text.chars() {
        match character {
            '[' => escaped.push_str("[[]"),
            '*' => escaped.push_str("[*]"),
            '?' => escaped.push_str("[?]"),
            '\\' => escaped.push_str(r"[\\]"),
            other => escaped.push(other),
        }
    }
    Cow::Owned(escaped)
}

// Swift compares whole grapheme clusters, so a special character that carries a combining mark is not special.
fn escape_whole_characters(path: &str) -> Cow<'_, str> {
    if !path.contains(['\\', '*', '?', '[']) {
        return Cow::Borrowed(path);
    }
    let mut escaped = String::with_capacity(path.len() + 8);
    for cluster in path.graphemes(true) {
        if matches!(cluster, "\\" | "*" | "?" | "[") {
            escaped.push('\\');
        }
        escaped.push_str(cluster);
    }
    Cow::Owned(escaped)
}
