use indexmap::IndexMap;

use crate::{JsDate, Origin};

#[derive(Clone, Debug, Default, PartialEq)]
pub enum JsValue {
    #[default]
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Date(JsDate),
    Array(Vec<JsValue>),
    Object(JsObject),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct JsObject(IndexMap<String, JsValue>, Origin);

pub(crate) fn array_index(key: &str) -> Option<u32> {
    let canonical = key == "0" || (!key.starts_with('0') && key.bytes().all(|byte| byte.is_ascii_digit()));
    key.parse().ok().filter(|index| canonical && *index != u32::MAX)
}

impl JsObject {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&mut self, key: impl Into<String>, value: impl Into<JsValue>) -> Option<JsValue> {
        self.1 = Origin::default();
        self.0.insert(key.into(), value.into())
    }

    pub fn with(mut self, key: impl Into<String>, value: impl Into<JsValue>) -> Self {
        self.insert(key, value);
        self
    }

    pub fn origin(&self) -> Origin {
        self.1
    }

    pub fn with_origin(mut self, origin: Origin) -> Self {
        self.1 = origin;
        self
    }

    pub fn get(&self, key: &str) -> Option<&JsValue> {
        self.0.get(key)
    }

    pub fn get_mut(&mut self, key: &str) -> Option<&mut JsValue> {
        self.1 = Origin::default();
        self.0.get_mut(key)
    }

    pub fn remove(&mut self, key: &str) -> Option<JsValue> {
        self.1 = Origin::default();
        self.0.shift_remove(key)
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.0.contains_key(key)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn extend(&mut self, other: JsObject) {
        self.1 = Origin::default();
        self.0.extend(other.0);
    }

    pub fn into_entries(self) -> impl Iterator<Item = (String, JsValue)> {
        self.0.into_iter()
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &JsValue)> {
        let mut indexed: Vec<_> =
            self.0.iter().filter_map(|(key, value)| Some((array_index(key)?, key, value))).collect();
        indexed.sort_by_key(|(index, ..)| *index);
        indexed.into_iter().map(|(_, key, value)| (key.as_str(), value)).chain(
            self.0.iter().filter(|(key, _)| array_index(key).is_none()).map(|(key, value)| (key.as_str(), value)),
        )
    }
}

impl<K: Into<String>, V: Into<JsValue>> FromIterator<(K, V)> for JsObject {
    fn from_iter<I: IntoIterator<Item = (K, V)>>(entries: I) -> Self {
        Self(entries.into_iter().map(|(key, value)| (key.into(), value.into())).collect(), Origin::default())
    }
}

impl JsValue {
    pub fn is_undefined(&self) -> bool {
        matches!(self, Self::Undefined)
    }

    pub fn is_nullish(&self) -> bool {
        matches!(self, Self::Undefined | Self::Null)
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(value) => Some(value),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Number(value) => Some(*value),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(value) => Some(*value),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[JsValue]> {
        match self {
            Self::Array(values) => Some(values),
            _ => None,
        }
    }

    pub fn as_object(&self) -> Option<&JsObject> {
        match self {
            Self::Object(object) => Some(object),
            _ => None,
        }
    }

    pub fn get(&self, key: &str) -> Option<&JsValue> {
        self.as_object()?.get(key)
    }
}

macro_rules! from_number {
    ($($kind:ty),*) => {$(
        impl From<$kind> for JsValue {
            fn from(value: $kind) -> Self {
                Self::Number(value as f64)
            }
        }
    )*};
}

from_number!(f64, f32, i32, u32, i16, u16, i8, u8);

impl From<bool> for JsValue {
    fn from(value: bool) -> Self {
        Self::Bool(value)
    }
}

impl From<String> for JsValue {
    fn from(value: String) -> Self {
        Self::String(value)
    }
}

impl From<&str> for JsValue {
    fn from(value: &str) -> Self {
        Self::String(value.to_owned())
    }
}

impl From<std::borrow::Cow<'_, str>> for JsValue {
    fn from(value: std::borrow::Cow<'_, str>) -> Self {
        Self::String(value.into_owned())
    }
}

impl From<JsDate> for JsValue {
    fn from(value: JsDate) -> Self {
        Self::Date(value)
    }
}

impl From<JsObject> for JsValue {
    fn from(value: JsObject) -> Self {
        Self::Object(value)
    }
}

impl<T: Into<JsValue>> From<Vec<T>> for JsValue {
    fn from(values: Vec<T>) -> Self {
        Self::Array(values.into_iter().map(Into::into).collect())
    }
}

impl<T: Into<JsValue>> From<Option<T>> for JsValue {
    fn from(value: Option<T>) -> Self {
        value.map_or(Self::Null, Into::into)
    }
}

impl From<serde_json::Value> for JsValue {
    fn from(value: serde_json::Value) -> Self {
        match value {
            serde_json::Value::Null => Self::Null,
            serde_json::Value::Bool(value) => Self::Bool(value),
            serde_json::Value::Number(value) => Self::Number(value.as_f64().unwrap_or(f64::NAN)),
            serde_json::Value::String(value) => Self::String(value),
            serde_json::Value::Array(values) => values.into(),
            serde_json::Value::Object(entries) => Self::Object(entries.into_iter().collect()),
        }
    }
}
