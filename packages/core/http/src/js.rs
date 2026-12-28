use js_compat::{JsValue, deeper, number_to_string};

pub(crate) fn to_text(value: &JsValue) -> String {
    match value {
        JsValue::Undefined => "undefined".to_owned(),
        JsValue::Null => "null".to_owned(),
        JsValue::Bool(value) => value.to_string(),
        JsValue::Number(value) => number_to_string(*value),
        JsValue::String(value) => value.clone(),
        JsValue::Date(value) => value.to_iso_string(),
        JsValue::Array(values) => {
            let item = |value: &JsValue| if value.is_nullish() { String::new() } else { deeper(|| to_text(value)) };
            values.iter().map(item).collect::<Vec<_>>().join(",")
        }
        JsValue::Object(_) => "[object Object]".to_owned(),
    }
}

pub(crate) fn to_number(value: &JsValue) -> f64 {
    match value {
        JsValue::Undefined | JsValue::Object(_) => f64::NAN,
        JsValue::Null => 0.0,
        JsValue::Bool(value) => f64::from(u8::from(*value)),
        JsValue::Number(value) => *value,
        JsValue::String(value) => js_compat::to_number(value),
        JsValue::Date(value) => value.millis() as f64,
        JsValue::Array(_) => js_compat::to_number(&to_text(value)),
    }
}

pub(crate) fn to_boolean(value: &JsValue) -> bool {
    match value {
        JsValue::Undefined | JsValue::Null => false,
        JsValue::Bool(value) => *value,
        JsValue::Number(value) => *value != 0.0 && !value.is_nan(),
        JsValue::String(value) => !value.is_empty(),
        JsValue::Date(_) | JsValue::Array(_) | JsValue::Object(_) => true,
    }
}

pub(crate) fn float_safe_remainder(value: f64, step: f64) -> f64 {
    let ratio = value / step;
    let rounded = (ratio + 0.5).floor();
    let tolerance = f64::EPSILON * ratio.abs().max(1.0);
    if (ratio - rounded).abs() < tolerance { 0.0 } else { ratio - rounded }
}
