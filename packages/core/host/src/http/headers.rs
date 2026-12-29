use component::{Error, Result};
use indexmap::IndexMap;
use js_compat::{JsObject, JsValue};

use super::parser::is_token;

/// The header list of a `Request`, which joins repeated names and remembers how the first one was written.
#[derive(Clone, Default)]
pub struct HeadersList(IndexMap<String, (String, String)>);

fn is_value(value: &str) -> bool {
    !value.contains(['\n', '\r', '\0'])
}

/// `new Headers(record)`
pub fn from_record(record: &[(String, String)]) -> Result<HeadersList> {
    let record: JsObject = record.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
    let mut headers = HeadersList::default();
    for (name, value) in text_entries(&record) {
        let value = value.trim_matches(['\n', '\r', '\t', ' ']);
        if name.is_empty() || !name.bytes().all(is_token) {
            return Err(Error::type_error(format!("Headers.append: \"{name}\" is an invalid header name.")));
        }
        if !is_value(value) {
            return Err(Error::type_error(format!("Headers.append: \"{value}\" is an invalid header value.")));
        }
        headers.append(name, value);
    }
    Ok(headers)
}

fn text_entries(record: &JsObject) -> impl Iterator<Item = (&str, &str)> {
    record.iter().filter_map(|(name, value)| Some((name, value.as_str()?)))
}

pub fn check_bytes(record: &[(String, String)]) -> Result<()> {
    record.iter().flat_map(|(name, value)| [name, value]).try_for_each(|text| {
        let Some((index, unit)) = text.encode_utf16().enumerate().find(|(_, unit)| *unit > 255) else { return Ok(()) };
        Err(Error::type_error(format!(
            "Cannot convert argument to a ByteString because the character at index {index} has a value of {unit} \
             which is greater than 255."
        )))
    })
}

impl HeadersList {
    pub fn append(&mut self, name: &str, value: &str) {
        let key = name.to_ascii_lowercase();
        let separator = if key == "cookie" { "; " } else { ", " };
        match self.0.get_mut(&key) {
            Some((_, known)) => {
                known.push_str(separator);
                known.push_str(value);
            }
            None => {
                self.0.insert(key, (name.to_owned(), value.to_owned()));
            }
        }
    }

    pub fn append_missing(&mut self, name: &str, value: &str) {
        if !self.contains(name) {
            self.append(name, value);
        }
    }

    pub fn set(&mut self, name: &str, value: &str) {
        self.0.insert(name.to_owned(), (name.to_owned(), value.to_owned()));
    }

    pub fn delete(&mut self, name: &str) {
        self.0.shift_remove(name);
    }

    pub fn contains(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }

    /// The order the headers are sent in, which is that of the properties of an object.
    pub fn entries(&self) -> Vec<(String, String)> {
        let object: JsObject = self.0.values().map(|(name, value)| (name.as_str(), value.as_str())).collect();
        let text = |value: JsValue| value.as_str().map(str::to_owned);
        object.into_entries().filter_map(|(name, value)| Some((name, text(value)?))).collect()
    }
}

/// `[...response.headers]`
pub fn sorted(received: Vec<(String, String)>) -> Vec<(String, String)> {
    let mut headers = HeadersList::default();
    let mut cookies = Vec::new();
    for (name, value) in received {
        if name == "set-cookie" {
            cookies.push(value);
        } else {
            headers.append(&name, &value);
        }
    }
    let mut sorted: Vec<_> = headers.0.into_iter().map(|(name, (_, value))| (name, value)).collect();
    sorted.extend(cookies.into_iter().map(|cookie| ("set-cookie".to_owned(), cookie)));
    sorted.sort_by(|(first, _), (second, _)| first.cmp(second));
    sorted
}
