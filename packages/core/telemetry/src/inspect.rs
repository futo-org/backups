use js_compat::{JsObject, JsValue, number_to_string};

const MAX_ARRAY_LENGTH: usize = 100;
const MAX_STRING_LENGTH: usize = 10_000;

#[derive(Clone, Copy)]
pub(crate) struct Inspect {
    pub(crate) colors: bool,
    pub(crate) compact: bool,
    pub(crate) depth: usize,
}

impl Inspect {
    pub(crate) fn format(self, value: &JsValue) -> String {
        self.value(value, 0, 0)
    }

    pub(crate) fn block(self, entries: Vec<String>, open: &str, close: &str, indent: usize) -> String {
        if self.compact {
            return format!("{open} {} {close}", entries.join(", "));
        }
        let margin = " ".repeat(indent);
        format!("{open}\n{margin}  {}\n{margin}{close}", entries.join(&format!(",\n{margin}  ")))
    }

    fn value(self, value: &JsValue, depth: usize, indent: usize) -> String {
        match value {
            JsValue::Undefined => self.style(90, 39, "undefined"),
            JsValue::Null => self.style(1, 22, "null"),
            JsValue::Bool(value) => self.style(33, 39, if *value { "true" } else { "false" }),
            JsValue::Number(value) if *value == 0.0 && value.is_sign_negative() => self.style(33, 39, "-0"),
            JsValue::Number(value) => self.style(33, 39, &number_to_string(*value)),
            JsValue::String(value) => self.string(value),
            JsValue::Date(value) => self.style(35, 39, &value.to_iso_string()),
            JsValue::Array(values) if values.is_empty() => "[]".to_owned(),
            JsValue::Object(object) if object.is_empty() => "{}".to_owned(),
            JsValue::Array(_) if depth > self.depth => self.style(36, 39, "[Array]"),
            JsValue::Object(_) if depth > self.depth => self.style(36, 39, "[Object]"),
            JsValue::Array(values) => self.array(values, depth, indent),
            JsValue::Object(object) => self.block(self.properties(object, depth, indent), "{", "}", indent),
        }
    }

    pub(crate) fn properties(self, object: &JsObject, depth: usize, indent: usize) -> Vec<String> {
        let nested = indent + if self.compact { 3 } else { 2 };
        object
            .iter()
            .map(|(key, value)| format!("{}: {}", self.key(key), self.value(value, depth + 1, nested)))
            .collect()
    }

    fn array(self, values: &[JsValue], depth: usize, indent: usize) -> String {
        let shown = values.iter().take(MAX_ARRAY_LENGTH);
        let mut entries: Vec<_> = shown.map(|value| self.value(value, depth + 1, indent + 2)).collect();
        entries.extend(more(values.len(), MAX_ARRAY_LENGTH, "item"));
        self.block(entries, "[", "]", indent)
    }

    fn key(self, key: &str) -> String {
        let is_word = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
        if key == "__proto__" {
            "['__proto__']".to_owned()
        } else if !key.is_empty() && !key.as_bytes()[0].is_ascii_digit() && key.bytes().all(is_word) {
            key.to_owned()
        } else {
            self.style(32, 39, &quote(key))
        }
    }

    fn string(self, value: &str) -> String {
        let length = value.encode_utf16().count();
        if length <= MAX_STRING_LENGTH {
            return self.style(32, 39, &quote(value));
        }
        let mut units = 0;
        let shown: String = value
            .chars()
            .take_while(|character| {
                units += character.len_utf16();
                units <= MAX_STRING_LENGTH
            })
            .collect();
        format!(
            "{}{}",
            self.style(32, 39, &quote(&shown)),
            more(length, MAX_STRING_LENGTH, "character").unwrap_or_default()
        )
    }

    fn style(self, open: u8, close: u8, text: &str) -> String {
        if self.colors { format!("\x1b[{open}m{text}\x1b[{close}m") } else { text.to_owned() }
    }
}

fn more(length: usize, limit: usize, unit: &str) -> Option<String> {
    let remaining = length.checked_sub(limit).filter(|remaining| *remaining > 0)?;
    Some(format!("... {remaining} more {unit}{}", if remaining > 1 { "s" } else { "" }))
}

fn quote(text: &str) -> String {
    let quote = match text {
        _ if !text.contains('\'') => '\'',
        _ if !text.contains('"') => '"',
        _ if !text.contains('`') && !text.contains("${") => '`',
        _ => '\'',
    };
    let mut out = String::with_capacity(text.len() + 2);
    out.push(quote);
    for character in text.chars() {
        match character {
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            '\\' => out.push_str("\\\\"),
            '\'' if quote == '\'' => out.push_str("\\'"),
            control if control.is_control() => out.push_str(&format!("\\x{:02X}", u32::from(control))),
            other => out.push(other),
        }
    }
    out.push(quote);
    out
}
