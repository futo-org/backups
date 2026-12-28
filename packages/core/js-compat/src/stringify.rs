use std::fmt::Write;

use crate::{JsObject, JsValue, number_to_string};

pub fn stringify(value: &JsValue) -> Option<String> {
    if value.is_undefined() {
        return None;
    }
    let mut out = String::new();
    write_value(&mut out, value);
    Some(out)
}

fn write_value(out: &mut String, value: &JsValue) {
    match value {
        JsValue::Undefined | JsValue::Null => out.push_str("null"),
        JsValue::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
        JsValue::Number(value) if value.is_finite() => out.push_str(&number_to_string(*value)),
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
    for character in value.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            control if control < ' ' => {
                let _ = write!(out, "\\u{:04x}", u32::from(control));
            }
            other => out.push(other),
        }
    }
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
