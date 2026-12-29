//! `dump(value, { skipInvalid: true, noRefs: true })` of js-yaml 5.

use std::fmt::Write;
use std::sync::LazyLock;

use fancy_regex::Regex;
use js_compat::numbers::{number_to_string, parse_float};
use js_compat::utf16;
use js_compat::{JsArray, JsObject, JsValue, deeper};

const INDENT: usize = 2;
const LINE_WIDTH: usize = 80;
const MIN_LINE_WIDTH: usize = 40;
const LONGEST_IMPLICIT_KEY: usize = 1024;

#[derive(Clone, Copy, PartialEq)]
enum Style {
    Plain,
    SingleQuoted,
    DoubleQuoted,
    Literal,
    Folded,
}

#[derive(Clone, Copy)]
struct Place {
    level: usize,
    is_compact: bool,
}

#[derive(Default)]
struct Presenter {
    is_open_ended: bool,
}

pub fn dump(value: &JsValue) -> String {
    if value.is_undefined() {
        return String::new();
    }
    let mut presenter = Presenter::default();
    let mut document = presenter.node(value, Place { level: 0, is_compact: true });
    document.push('\n');
    if presenter.is_open_ended {
        document.push_str("...\n");
    }
    document
}

fn new_line(level: usize) -> String {
    format!("\n{}", " ".repeat(INDENT * level))
}

fn joins_line(text: &str) -> bool {
    !text.is_empty() && !text.starts_with('\n')
}

impl Presenter {
    fn node(&mut self, value: &JsValue, place: Place) -> String {
        if !matches!(value, JsValue::Array(items) if !items.is_empty()) && !matches!(value, JsValue::Object(_)) {
            self.is_open_ended = false;
        }
        match value {
            JsValue::Undefined | JsValue::Null => "null".to_owned(),
            JsValue::Bool(value) => value.to_string(),
            JsValue::Number(value) => number(*value),
            JsValue::Date(date) => date.to_iso_string(),
            JsValue::String(text) => self.text(text, place.level),
            JsValue::Array(items) if items.is_empty() => "[]".to_owned(),
            JsValue::Array(items) => deeper(|| self.sequence(items, place)),
            JsValue::Object(object) => deeper(|| self.mapping(object, place)),
        }
    }

    fn sequence(&mut self, items: &JsArray, place: Place) -> String {
        let mut result = String::new();
        for item in items {
            let item = self.node(item, Place { level: place.level + 1, is_compact: true });
            if !place.is_compact || !result.is_empty() {
                result.push_str(&new_line(place.level));
            }
            result.push_str(if joins_line(&item) { "- " } else { "-" });
            result.push_str(&item);
        }
        result
    }

    fn mapping(&mut self, object: &JsObject, place: Place) -> String {
        let mut result = String::new();
        for (key, value) in object.iter().filter(|(_, value)| !value.is_undefined()) {
            if !place.is_compact || !result.is_empty() {
                result.push_str(&new_line(place.level));
            }
            let key_text = render_key(key);
            let is_explicit = key.contains('\n') || key_text.chars().count() > LONGEST_IMPLICIT_KEY;
            if is_explicit {
                result.push_str("? ");
            }
            result.push_str(&key_text);
            if is_explicit {
                result.push_str(&new_line(place.level));
            }
            let value = self.node(value, Place { level: place.level + 1, is_compact: is_explicit });
            result.push_str(if joins_line(&value) { ": " } else { ":" });
            result.push_str(&value);
        }
        if result.is_empty() {
            self.is_open_ended = false;
            return "{}".to_owned();
        }
        result
    }

    fn text(&mut self, text: &str, level: usize) -> String {
        let indent = INDENT * level.max(1);
        let style = value_style(text, indent, level == 0);
        self.is_open_ended =
            matches!(style, Style::Literal | Style::Folded) && (text == "\n" || text.ends_with("\n\n"));
        match style {
            Style::Plain => text.to_owned(),
            Style::SingleQuoted => single_quoted(text),
            Style::DoubleQuoted => double_quoted(text),
            Style::Literal => block('|', text, text, level, indent),
            Style::Folded => block('>', text, &fold(text, line_width(indent)), level, indent),
        }
    }
}

fn number(value: f64) -> String {
    if value.is_nan() {
        return ".nan".to_owned();
    }
    if value.is_infinite() {
        return if value > 0.0 { ".inf" } else { "-.inf" }.to_owned();
    }
    if value == 0.0 && value.is_sign_negative() {
        return "-0.0".to_owned();
    }
    let text = number_to_string(value);
    match text.split_once('e') {
        Some((digits, exponent)) if !digits.contains('.') => format!("{digits}.e{exponent}"),
        _ => text,
    }
}

fn render_key(key: &str) -> String {
    match settled(if is_plain(key, false) { Style::Plain } else { quoted_style(key, false) }, key) {
        Style::Plain => key.to_owned(),
        Style::SingleQuoted => single_quoted(key),
        _ => double_quoted(key),
    }
}

/// Text that would be invisible unquoted is always escaped.
fn settled(style: Style, text: &str) -> Style {
    let is_blank = !text.is_empty() && text.chars().all(utf16::is_js_space);
    if is_blank || text.contains(is_invisible) { Style::DoubleQuoted } else { style }
}

fn is_invisible(character: char) -> bool {
    matches!(character, '\t' | '\u{7f}'..='\u{a0}' | '\u{2028}' | '\u{2029}' | '\u{feff}' | '\u{fffe}' | '\u{ffff}')
}

fn quoted_style(text: &str, allows_lines: bool) -> Style {
    let is_allowed = |character: char| character == '\t' || character >= ' ' || (allows_lines && character == '\n');
    let loses_space = [" \n", "\t\n", "\n ", "\n\t"].iter().any(|pair| text.contains(pair));
    if text.chars().all(is_allowed) && !loses_space { Style::SingleQuoted } else { Style::DoubleQuoted }
}

fn value_style(text: &str, indent: usize, is_first_line: bool) -> Style {
    let style = settled(Style::Plain, text);
    if style != Style::Plain {
        return style;
    }
    let is_multiline = text.contains('\n');
    if !text.chars().all(|character| character == '\n' || is_nb_char(character)) {
        return Style::DoubleQuoted;
    }
    let width = line_width(indent);
    let must_fold = |line: &str| utf16::len(line) > width && !line.starts_with(' ') && next_break(line, 0).is_some();
    if text.split('\n').any(must_fold) {
        return Style::Folded;
    }
    if is_multiline {
        return Style::Literal;
    }
    let is_marker = is_first_line && FORBIDDEN_FIRST_LINE.is_match(text).unwrap_or(false);
    if is_plain(text, true) && !is_marker { Style::Plain } else { quoted_style(text, true) }
}

fn line_width(indent: usize) -> usize {
    LINE_WIDTH.saturating_sub(indent).max(MIN_LINE_WIDTH)
}

/// `nb-char` of the YAML specification.
fn is_nb_char(character: char) -> bool {
    matches!(character,
        '\t' | ' '..='~' | '\u{85}' | '\u{a0}'..='\u{d7ff}' | '\u{e000}'..='\u{fefe}' | '\u{ff00}'..='\u{fffd}'
        | '\u{10000}'..)
}

fn is_ns_char(character: char) -> bool {
    is_nb_char(character) && !matches!(character, ' ' | '\t')
}

fn is_plain(text: &str, allows_lines: bool) -> bool {
    has_plain_characters(text, allows_lines) && !resolves_to_other_type(text) && text != "="
}

fn has_plain_characters(text: &str, allows_lines: bool) -> bool {
    let mut previous = None;
    let mut rest = text.chars().peekable();
    while let Some(character) = rest.next() {
        let is_next_solid = rest.peek().is_some_and(|next| is_ns_char(*next));
        let is_space = |character: char| matches!(character, ' ' | '\t');
        let is_valid = match (previous, character) {
            (None, '?' | ':' | '-') | (_, ':') => is_next_solid,
            (None, first) => is_ns_char(first) && !",[]{}#&*!|>'\"%@`".contains(first),
            (Some(previous), '\n') => allows_lines && !is_space(previous) && rest.peek().is_some(),
            (Some(previous), space) if is_space(space) => {
                previous != '\n' && rest.peek().is_some_and(|next| *next != '\n')
            }
            (Some(previous), '#') => !is_space(previous) && previous != '\n',
            (Some(_), other) => is_ns_char(other),
        };
        if !is_valid {
            return false;
        }
        previous = Some(character);
    }
    true
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

static FORBIDDEN_FIRST_LINE: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?:---|\.\.\.)(?:$|[ \t\n\r])"));
static INTEGER: LazyLock<Regex> = LazyLock::new(|| {
    regex(concat!(
        r"^(?:[-+]?0b[01_]+|[-+]?0[0-7_]+|[-+]?0x[0-9a-fA-F_]+|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+",
        r"|[-+]?(?:0|[1-9][0-9_]*))\z"
    ))
});
static CORE_INTEGER: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?:0o[0-7]+|0x[0-9a-fA-F]+|[-+]?[0-9]+)\z"));
static FLOAT: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"^(?:[-+]?(?:(?:[0-9][0-9_]*)?\.[0-9_]*)(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*)\z")
});
static CORE_FLOAT: LazyLock<Regex> =
    LazyLock::new(|| regex(r"^(?:[-+]?[0-9]+(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?|[-+]?\.[0-9]+(?:[eE][-+]?[0-9]+)?)\z"));
static SPECIAL_FLOAT: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?:[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))\z"));
static DATE: LazyLock<Regex> = LazyLock::new(|| regex(r"^([0-9]{4})-([0-9]{2})-([0-9]{2})\z"));
static TIMESTAMP: LazyLock<Regex> = LazyLock::new(|| {
    regex(concat!(
        r"^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:[Tt]|[ \t]+)([0-9]{1,2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]*)?",
        r"(?:[ \t]*(?:Z|[-+]([0-9]{1,2})(?::([0-9]{2}))?))?\z"
    ))
});

fn resolves_to_other_type(text: &str) -> bool {
    match text.as_bytes().first() {
        None => true,
        Some(b'<') => text == "<<",
        Some(b'~' | b'a'..=b'z' | b'A'..=b'Z') => is_word_value(text),
        Some(b'-' | b'+' | b'.' | b'0'..=b'9') => is_integer(text) || is_float(text) || is_timestamp(text),
        Some(_) => false,
    }
}

fn is_word_value(text: &str) -> bool {
    matches!(
        text,
        "~" | "null"
            | "Null"
            | "NULL"
            | "true"
            | "True"
            | "TRUE"
            | "y"
            | "Y"
            | "yes"
            | "Yes"
            | "YES"
            | "on"
            | "On"
            | "ON"
            | "false"
            | "False"
            | "FALSE"
            | "n"
            | "N"
            | "no"
            | "No"
            | "NO"
            | "off"
            | "Off"
            | "OFF"
    )
}

fn is_integer(text: &str) -> bool {
    let matches = |pattern: &Regex| pattern.is_match(text).unwrap_or(false);
    let digits = text.trim_start_matches(['-', '+']).replace('_', "");
    let parse = |digits: &str, radix: u32| {
        let value = digits.chars().filter_map(|digit| digit.to_digit(radix)).map(f64::from);
        !digits.is_empty() && value.fold(0.0, |total, digit| total * f64::from(radix) + digit).is_finite()
    };
    let is_finite = match digits.get(..2) {
        Some("0b") => parse(&digits[2..], 2),
        Some("0o") => parse(&digits[2..], 8),
        Some("0x") => parse(&digits[2..], 16),
        _ if digits.contains(':') => is_sexagesimal(&digits),
        _ => parse(&digits, if digits.starts_with('0') && !matches(&CORE_INTEGER) { 8 } else { 10 }),
    };
    is_finite && (matches(&INTEGER) || matches(&CORE_INTEGER))
}

fn is_sexagesimal(digits: &str) -> bool {
    digits.split(':').fold(0.0, |total, part| total * 60.0 + js_compat::numbers::to_number(part)).is_finite()
}

fn is_float(text: &str) -> bool {
    let matches = |pattern: &Regex| pattern.is_match(text).unwrap_or(false);
    if matches(&SPECIAL_FLOAT) {
        return true;
    }
    let digits = text.replace('_', "");
    let is_finite = if digits.contains(':') {
        is_sexagesimal(digits.trim_start_matches(['-', '+']))
    } else {
        parse_float(&digits).is_finite()
    };
    is_finite && (matches(&FLOAT) || matches(&CORE_FLOAT))
}

fn is_timestamp(text: &str) -> bool {
    let captures = |pattern: &Regex| {
        let captures = pattern.captures(text).ok()??;
        let part = |index| captures.get(index).map_or(0, |part| part.as_str().parse::<u32>().unwrap_or(u32::MAX));
        Some([1, 2, 3, 4, 5, 6, 7, 8].map(part))
    };
    let Some([year, month, day, hour, minute, second, offset_hour, offset_minute]) =
        captures(&DATE).or_else(|| captures(&TIMESTAMP))
    else {
        return false;
    };
    let is_leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        2 if is_leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    (1..=days).contains(&day)
        && hour.max(offset_hour) <= 23
        && [minute, second, offset_minute].iter().all(|part| *part <= 59)
}

fn single_quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

fn double_quoted(text: &str) -> String {
    let mut quoted = String::with_capacity(text.len() + 2);
    quoted.push('"');
    for character in text.chars() {
        let short = match character {
            '\0' => '0',
            '\u{7}' => 'a',
            '\u{8}' => 'b',
            '\t' => 't',
            '\n' => 'n',
            '\u{b}' => 'v',
            '\u{c}' => 'f',
            '\r' => 'r',
            '\u{1b}' => 'e',
            '"' | '\\' => character,
            '\u{85}' => 'N',
            '\u{a0}' => '_',
            '\u{2028}' => 'L',
            '\u{2029}' => 'P',
            '\0'..='\u{1f}' | '\u{7f}'..='\u{a0}' => {
                let _ = write!(quoted, "\\x{:02X}", u32::from(character));
                continue;
            }
            '\u{feff}' | '\u{fffe}' | '\u{ffff}' => {
                let _ = write!(quoted, "\\u{:04X}", u32::from(character));
                continue;
            }
            other => {
                quoted.push(other);
                continue;
            }
        };
        quoted.push('\\');
        quoted.push(short);
    }
    quoted.push('"');
    quoted
}

fn block(marker: char, text: &str, content: &str, level: usize, indent: usize) -> String {
    let mut result = String::from(marker);
    if text.trim_start_matches('\n').starts_with(' ') {
        let _ = write!(result, "{}", if level == 0 { indent + 1 } else { INDENT });
    }
    if !text.ends_with('\n') {
        result.push('-');
    } else if text == "\n" || text.ends_with("\n\n") {
        result.push('+');
    }
    let pad = " ".repeat(indent);
    for line in content.strip_suffix('\n').unwrap_or(content).split('\n') {
        result.push('\n');
        if !line.is_empty() {
            result.push_str(&pad);
            result.push_str(line);
        }
    }
    result
}

fn next_break(line: &str, from: usize) -> Option<usize> {
    let bytes = line.as_bytes();
    let is_break = |at: &usize| bytes[*at] == b' ' && bytes.get(at + 1).is_some_and(|next| !b" \t".contains(next));
    (from..bytes.len()).find(is_break)
}

fn is_more_indented(line: &str) -> bool {
    line.starts_with([' ', '\t'])
}

fn fold_line(line: &str, width: usize, result: &mut String) {
    if line.is_empty() || is_more_indented(line) {
        return result.push_str(line);
    }
    let exceeds = |start: usize, end: usize| utf16::len(&line[start..end]) > width;
    let (mut start, mut current, mut from) = (0, 0, 0);
    while let Some(next) = next_break(line, from) {
        if exceeds(start, next) {
            let end = if current > start { current } else { next };
            result.push_str(&line[start..end]);
            result.push('\n');
            start = end + 1;
        }
        current = next;
        from = next + 2;
    }
    if exceeds(start, line.len()) && current > start {
        result.push_str(&line[start..current]);
        result.push('\n');
        start = current + 1;
    }
    result.push_str(&line[start..]);
}

fn fold(text: &str, width: usize) -> String {
    let mut result = String::with_capacity(text.len() + text.len() / width + 1);
    let first_end = text.find('\n').unwrap_or(text.len());
    fold_line(&text[..first_end], width, &mut result);
    let mut was_more_indented = text.starts_with('\n') || is_more_indented(text);
    let mut rest = &text[first_end..];
    while !rest.is_empty() {
        let breaks = rest.len() - rest.trim_start_matches('\n').len();
        let after = &rest[breaks..];
        let line = &after[..after.find('\n').unwrap_or(after.len())];
        let is_indented = is_more_indented(line);
        result.push_str(&rest[..breaks]);
        if !was_more_indented && !is_indented && !line.is_empty() {
            result.push('\n');
        }
        fold_line(line, width, &mut result);
        was_more_indented = is_indented;
        rest = &after[line.len()..];
    }
    result
}
