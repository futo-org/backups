use js_compat::uri::encode_uri_component;
use js_compat::{JsObject, JsValue, number_to_string};

pub fn encode_form(params: &JsObject) -> String {
    let mut form = String::new();
    for (key, value) in params.iter() {
        append(&mut form, key, value);
    }
    form
}

fn append(form: &mut String, key: &str, value: &JsValue) {
    let text = match value {
        JsValue::Undefined => return,
        JsValue::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                append(form, &format!("{key}[{index}]"), item);
            }
            return;
        }
        JsValue::Object(object) => {
            for (name, item) in object.iter() {
                append(form, &format!("{key}[{name}]"), item);
            }
            return;
        }
        JsValue::Null => String::new(),
        JsValue::Bool(value) => value.to_string(),
        JsValue::Number(value) => number_to_string(*value),
        JsValue::String(value) => encode(value),
        JsValue::Date(value) => value.millis().div_euclid(1000).to_string(),
    };
    if !form.is_empty() {
        form.push('&');
    }
    form.push_str(&encode(key));
    form.push('=');
    form.push_str(&text);
}

fn encode(text: &str) -> String {
    let mut encoded = encode_uri_component(text);
    for (from, to) in [("!", "%21"), ("*", "%2A"), ("(", "%28"), (")", "%29"), ("'", "%27"), ("%5B", "["), ("%5D", "]")]
    {
        if encoded.contains(from) {
            encoded = encoded.replace(from, to);
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use js_compat::{JsObject, JsValue};

    use super::encode_form;

    #[test]
    fn nests_with_plain_brackets_and_escapes_like_qs() {
        let items: JsValue = vec![JsObject::new().with("price", "p*(1)!'")].into();
        let params = JsObject::new()
            .with("query", "metadata['sub']:'a b+c'")
            .with("items", items)
            .with("empty", JsValue::Null)
            .with("absent", JsValue::Undefined)
            .with("enabled", true)
            .with("limit", 10);
        assert_eq!(
            encode_form(&params),
            "query=metadata[%27sub%27]%3A%27a%20b%2Bc%27&items[0][price]=p%2A%281%29%21%27&empty=&enabled=true&limit=10"
        );
    }
}
