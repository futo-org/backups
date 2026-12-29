use std::fmt::Write;

use component::model::{UNDEFINED_DATE, UNDEFINED_NUMBER, UNDEFINED_TEXT};
use js_compat::{JsDate, JsObject, JsValue, Origin, deeper, json_parse, stringify};

const UNDEFINED: &str = "{\"$undef\":1}";
const TAGS: [&str; 8] = ["$big", "$bytes", "$url", "$map", "$set", "$err", "$json", "$promise"];
const MARKER: char = '\u{FDD0}';
const INVALID_DATE: JsDate = JsDate(i64::MAX);

pub fn encode(value: &JsValue) -> String {
    let mut out = String::new();
    write_value(&mut out, value);
    out
}

fn write_value(out: &mut String, value: &JsValue) {
    match value {
        JsValue::Undefined => out.push_str(UNDEFINED),
        JsValue::Null => out.push_str("null"),
        JsValue::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
        JsValue::Number(value) => write_number(out, *value),
        JsValue::String(value) if value == UNDEFINED_TEXT => out.push_str(UNDEFINED),
        JsValue::String(value) => write_string(out, value),
        JsValue::Date(value) => write_date(out, *value),
        JsValue::Array(values) => write_array(out, values),
        JsValue::Object(object) => write_object(out, object),
    }
}

fn write_number(out: &mut String, value: f64) {
    match value {
        _ if value.to_bits() == UNDEFINED_NUMBER => out.push_str(UNDEFINED),
        _ if value.is_nan() => out.push_str("{\"$num\":\"NaN\"}"),
        f64::INFINITY => out.push_str("{\"$num\":\"Infinity\"}"),
        f64::NEG_INFINITY => out.push_str("{\"$num\":\"-Infinity\"}"),
        _ if value == 0.0 && value.is_sign_negative() => out.push_str("{\"$num\":\"-0\"}"),
        _ => out.push_str(&js_compat::number_to_string(value)),
    }
}

fn write_date(out: &mut String, value: JsDate) {
    match value {
        UNDEFINED_DATE => out.push_str(UNDEFINED),
        INVALID_DATE => out.push_str("{\"$date\":null}"),
        JsDate(millis) => {
            let _ = write!(out, "{{\"$date\":{millis}}}");
        }
    }
}

fn write_string(out: &mut String, value: &str) {
    let text = if value.contains(MARKER) { value.replace(MARKER, "") } else { value.to_owned() };
    out.push_str(&stringify(&JsValue::String(text)).unwrap_or_default());
}

fn write_array(out: &mut String, values: &[JsValue]) {
    out.push('[');
    for (index, value) in values.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        deeper(|| write_value(out, value));
    }
    out.push(']');
}

fn write_object(out: &mut String, object: &JsObject) {
    if let Some(reference) = object.origin().reference() {
        let _ = write!(out, "{{\"$o\":{reference}}}");
        return;
    }
    let is_tagged = object.len() == 1;
    out.push('{');
    for (index, (key, value)) in object.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        match key.starts_with('$') && !(is_tagged && TAGS.contains(&key)) {
            true => write_string(out, &format!("${key}")),
            false => write_string(out, key),
        }
        out.push(':');
        deeper(|| write_value(out, value));
    }
    out.push('}');
}

pub fn decode(text: &str) -> JsValue {
    if text.is_empty() {
        return JsValue::Undefined;
    }
    resolve(json_parse(text).expect("the glue sends JSON"))
}

pub fn decode_all(text: &str) -> Vec<JsValue> {
    match decode(text) {
        JsValue::Array(values) => values.into_vec(),
        value => vec![value],
    }
}

fn resolve(value: JsValue) -> JsValue {
    deeper(|| match value {
        JsValue::Array(values) => JsValue::Array(values.into_iter().map(resolve).collect()),
        JsValue::Object(object) => resolve_object(object),
        value => value,
    })
}

fn unescape(key: String) -> String {
    if key.starts_with("$$") { key[1..].to_owned() } else { key }
}

fn resolve_object(object: JsObject) -> JsValue {
    if object.contains_key("$undef") {
        return JsValue::Undefined;
    }
    if let Some(number) = object.get("$num").and_then(JsValue::as_str) {
        return JsValue::Number(js_compat::to_number(number));
    }
    if let Some(millis) = object.get("$date") {
        return JsValue::Date(millis.as_f64().map_or(INVALID_DATE, |millis| JsDate(millis as i64)));
    }
    let mut origin = Origin::default();
    let mut resolved = JsObject::new();
    for (key, value) in object.into_entries() {
        match (key.as_str(), value.as_f64()) {
            ("$o", Some(reference)) => origin = Origin::new(reference as u32),
            _ => {
                resolved.insert(unescape(key), resolve(value));
            }
        }
    }
    JsValue::Object(resolved.with_origin(origin))
}
