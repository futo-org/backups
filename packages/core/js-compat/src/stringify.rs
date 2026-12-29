use std::fmt::Write;

use crate::numbers::write_number;
use crate::value::array_index;
use crate::{JsError, JsObject, JsValue, deeper};

/// From this many keys on, V8 keeps an object in a hash table.
const DICTIONARY_KEYS: usize = 128;

pub fn stringify(value: &JsValue) -> Option<String> {
    stringify_within(value, usize::MAX).ok().flatten()
}

/// V8 writes plain objects and arrays without recursion, and everything else with a recursion that ends in a
/// `RangeError` when more than `levels` containers are nested.
pub fn stringify_within(value: &JsValue, levels: usize) -> Result<Option<String>, JsError> {
    if value.is_undefined() {
        return Ok(None);
    }
    let mut writer = Writer::default();
    writer.value(value);
    if writer.is_recursive && writer.deepest > levels {
        return Err(JsError::range("Maximum call stack size exceeded"));
    }
    Ok(Some(writer.out))
}

pub fn stringify_pretty(value: &JsValue) -> Option<String> {
    if value.is_undefined() {
        return None;
    }
    let mut out = String::new();
    write_pretty(&mut out, value, 1);
    Some(out)
}

fn write_pretty(out: &mut String, value: &JsValue, depth: usize) {
    fn break_line(out: &mut String, depth: usize) {
        out.push('\n');
        out.extend(std::iter::repeat_n("  ", depth));
    }
    match value {
        JsValue::Array(values) if !values.is_empty() => {
            for (index, value) in values.iter().enumerate() {
                out.push(if index == 0 { '[' } else { ',' });
                break_line(out, depth);
                deeper(|| write_pretty(out, value, depth + 1));
            }
            break_line(out, depth - 1);
            out.push(']');
        }
        JsValue::Object(object) if object.iter().any(|(_, value)| !value.is_undefined()) => {
            for (index, (key, value)) in object.iter().filter(|(_, value)| !value.is_undefined()).enumerate() {
                out.push(if index == 0 { '{' } else { ',' });
                break_line(out, depth);
                write_string(out, key);
                out.push_str(": ");
                deeper(|| write_pretty(out, value, depth + 1));
            }
            break_line(out, depth - 1);
            out.push('}');
        }
        value => out.push_str(&stringify(value).unwrap_or_else(|| "null".to_owned())),
    }
}

#[derive(Default)]
struct Writer {
    out: String,
    depth: usize,
    deepest: usize,
    is_recursive: bool,
}

impl Writer {
    fn value(&mut self, value: &JsValue) {
        match value {
            JsValue::Undefined | JsValue::Null => self.out.push_str("null"),
            JsValue::Bool(value) => self.out.push_str(if *value { "true" } else { "false" }),
            JsValue::Number(value) if value.is_finite() => write_number(&mut self.out, *value),
            JsValue::Number(_) => self.out.push_str("null"),
            JsValue::String(value) => write_string(&mut self.out, value),
            JsValue::Date(value) => {
                self.is_recursive = true;
                write_string(&mut self.out, &value.to_iso_string());
            }
            JsValue::Array(values) => self.nested(|writer| writer.array(values)),
            JsValue::Object(object) => self.nested(|writer| writer.object(object)),
        }
    }

    fn nested(&mut self, write: impl FnOnce(&mut Self)) {
        self.depth += 1;
        self.deepest = self.deepest.max(self.depth);
        deeper(|| write(self));
        self.depth -= 1;
    }

    fn array(&mut self, values: &[JsValue]) {
        self.out.push('[');
        for (index, value) in values.iter().enumerate() {
            if index > 0 {
                self.out.push(',');
            }
            self.value(value);
        }
        self.out.push(']');
    }

    fn object(&mut self, object: &JsObject) {
        let mut entries = object.iter().peekable();
        let has_index = entries.peek().is_some_and(|(key, _)| array_index(key).is_some());
        self.is_recursive |= object.is_bare() || has_index || object.len() >= DICTIONARY_KEYS;
        self.out.push('{');
        let mut first = true;
        for (key, value) in entries.filter(|(_, value)| !value.is_undefined()) {
            if !std::mem::take(&mut first) {
                self.out.push(',');
            }
            write_string(&mut self.out, key);
            self.out.push(':');
            self.value(value);
        }
        self.out.push('}');
    }
}

fn write_string(out: &mut String, value: &str) {
    out.push('"');
    let mut copied = 0;
    for (index, byte) in value.bytes().enumerate() {
        if byte >= b' ' && byte != b'"' && byte != b'\\' {
            continue;
        }
        out.push_str(&value[copied..index]);
        copied = index + 1;
        match byte {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            8 => out.push_str("\\b"),
            12 => out.push_str("\\f"),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            control => {
                let _ = write!(out, "\\u{control:04x}");
            }
        }
    }
    out.push_str(&value[copied..]);
    out.push('"');
}

#[cfg(test)]
mod tests {
    use crate::{JsDate, JsObject, JsValue, stringify};

    #[test]
    fn follows_json_stringify() {
        let object = JsObject::new()
            .with("b", 1e21)
            .with("10", "ten")
            .with("2", "two")
            .with("gone", JsValue::Undefined)
            .with("list", vec![JsValue::Undefined, JsValue::Number(f64::NAN), JsValue::Number(-0.0)])
            .with("at", JsDate(0))
            .with("text", "a\u{1}\"\u{2028}/");
        assert_eq!(
            stringify(&object.into()).unwrap(),
            "{\"2\":\"two\",\"10\":\"ten\",\"b\":1e+21,\"list\":[null,null,0],\"at\":\"1970-01-01T00:00:00.000Z\",\"text\":\"a\\u0001\\\"\u{2028}/\"}"
        );
        assert_eq!(stringify(&JsValue::Undefined), None);
    }
}
