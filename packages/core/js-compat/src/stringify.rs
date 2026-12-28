use std::fmt::Write;

use crate::numbers::write_number;
use crate::{JsObject, JsValue};

pub fn stringify(value: &JsValue) -> Option<String> {
    if value.is_undefined() {
        return None;
    }
    let mut out = String::new();
    write_value(&mut out, value);
    Some(out)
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
                write_pretty(out, value, depth + 1);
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
                write_pretty(out, value, depth + 1);
            }
            break_line(out, depth - 1);
            out.push('}');
        }
        value => write_value(out, value),
    }
}

fn write_value(out: &mut String, value: &JsValue) {
    match value {
        JsValue::Undefined | JsValue::Null => out.push_str("null"),
        JsValue::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
        JsValue::Number(value) if value.is_finite() => write_number(out, *value),
        JsValue::Number(_) => out.push_str("null"),
        JsValue::String(value) => write_string(out, value),
        JsValue::Date(value) => write_string(out, &value.to_iso_string()),
        JsValue::Array(values) => write_array(out, values),
        JsValue::Object(object) => write_object(out, object),
    }
}

fn write_array(out: &mut String, values: &[JsValue]) {
    out.push('[');
    for (index, value) in values.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        write_value(out, value);
    }
    out.push(']');
}

fn write_object(out: &mut String, object: &JsObject) {
    out.push('{');
    let mut first = true;
    for (key, value) in object.iter().filter(|(_, value)| !value.is_undefined()) {
        if !std::mem::take(&mut first) {
            out.push(',');
        }
        write_string(out, key);
        out.push(':');
        write_value(out, value);
    }
    out.push('}');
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
