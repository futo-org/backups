use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use bytes::Bytes;
use indexmap::IndexMap;
use js_compat::{JsDate, JsObject, JsValue};

use crate::{Error, Rest, Result};

pub trait ToJs {
    fn to_js(&self) -> JsValue;

    fn into_js(self) -> JsValue
    where
        Self: Sized,
    {
        self.to_js()
    }

    fn is_absent(&self) -> bool {
        false
    }

    fn is_placeholder(&self) -> bool {
        false
    }
}

pub trait FromJs: Sized {
    /// Whether a query may leave the column out, which happens to `returning *` before the migration that adds it.
    const MAY_BE_MISSING: bool = false;

    fn from_js(value: JsValue) -> Result<Self>;

    fn from_missing() -> Result<Self> {
        Self::from_js(JsValue::Undefined)
    }

    fn placeholder() -> Option<Self> {
        None
    }
}

pub const UNDEFINED_TEXT: &str = "\u{FDD0}undefined";
pub const UNDEFINED_NUMBER: u64 = 0x7ff8_00de_fd00_0001;
pub const UNDEFINED_DATE: JsDate = JsDate(i64::MIN);

pub fn tagged(tag: &str, value: impl Into<JsValue>) -> JsValue {
    JsObject::new().with(tag, value).into()
}

pub fn untag<'a>(value: &'a JsValue, tag: &str) -> Option<&'a JsValue> {
    value.as_object().filter(|object| object.len() == 1)?.get(tag)
}

pub fn mismatch(expected: &str, value: &JsValue) -> Error {
    let actual = match value {
        JsValue::Undefined => "undefined",
        JsValue::Null => "null",
        JsValue::Bool(_) => "a boolean",
        JsValue::Number(_) => "a number",
        JsValue::String(_) => "a string",
        JsValue::Date(_) => "a Date",
        JsValue::Array(_) => "an array",
        JsValue::Object(_) => "an object",
    };
    Error::type_error(format!("expected {expected}, received {actual}"))
}

pub fn within<T>(outcome: Result<T>, owner: &str, name: &str) -> Result<T> {
    outcome.map_err(|error| Error::type_error(format!("{owner}.{name}: {}", error.message())))
}

#[cfg(feature = "bridge")]
pub fn lenient<T: FromJs>(outcome: Result<T>, value_is_undefined: bool) -> Result<T> {
    match outcome {
        Err(error) if value_is_undefined && crate::bridge::active() => T::placeholder().ok_or(error),
        outcome => outcome,
    }
}

#[cfg(not(feature = "bridge"))]
#[inline(always)]
pub fn lenient<T: FromJs>(outcome: Result<T>, _: bool) -> Result<T> {
    outcome
}

fn decode<T: FromJs>(value: Option<JsValue>) -> Result<T> {
    let undefined = value.as_ref().is_none_or(JsValue::is_undefined);
    lenient(value.map_or_else(T::from_missing, T::from_js), undefined)
}

pub fn open(value: JsValue, owner: &str) -> Result<JsObject> {
    #[cfg(feature = "bridge")]
    let value = crate::bridge::expand(value);
    match value {
        JsValue::Object(object) => Ok(object),
        value => Err(mismatch(owner, &value)),
    }
}

pub fn field<T: FromJs>(object: &mut JsObject, name: &'static str, owner: &str, rest: &mut Rest) -> Result<T> {
    let value = object.get_mut(name).map(std::mem::take);
    rest.note(name, value.as_ref());
    within(decode(value), owner, name)
}

pub fn column<T: FromJs>(value: Option<JsValue>, name: &'static str, owner: &str) -> Result<T> {
    if value.is_none() && !T::MAY_BE_MISSING {
        return Err(Error::type_error(format!("{owner}: the query returned no column \"{name}\"")));
    }
    within(decode(value), owner, name)
}

pub fn undefined_if_none<T: ToJs>(value: Option<T>) -> JsValue {
    value.map_or(JsValue::Undefined, ToJs::into_js)
}

macro_rules! transparent {
    () => {
        fn to_js(&self) -> JsValue {
            (**self).to_js()
        }

        fn is_absent(&self) -> bool {
            (**self).is_absent()
        }

        fn is_placeholder(&self) -> bool {
            (**self).is_placeholder()
        }
    };
}

impl<T: ToJs + ?Sized> ToJs for &T {
    transparent!();
}

impl<T: ToJs + ?Sized> ToJs for Box<T> {
    transparent!();
}

impl<T: ToJs + ?Sized> ToJs for Arc<T> {
    transparent!();
}

impl<T: FromJs> FromJs for Box<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        T::from_js(value).map(Self::new)
    }

    fn placeholder() -> Option<Self> {
        T::placeholder().map(Self::new)
    }
}

impl<T: FromJs> FromJs for Arc<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        T::from_js(value).map(Self::new)
    }

    fn placeholder() -> Option<Self> {
        T::placeholder().map(Self::new)
    }
}

impl ToJs for JsValue {
    fn to_js(&self) -> JsValue {
        self.clone()
    }

    fn into_js(self) -> JsValue {
        self
    }

    fn is_placeholder(&self) -> bool {
        self.is_undefined()
    }
}

impl FromJs for JsValue {
    fn from_js(value: JsValue) -> Result<Self> {
        Ok(value)
    }
}

impl ToJs for JsObject {
    fn to_js(&self) -> JsValue {
        JsValue::Object(self.clone())
    }

    fn into_js(self) -> JsValue {
        JsValue::Object(self)
    }
}

impl FromJs for JsObject {
    fn from_js(value: JsValue) -> Result<Self> {
        open(value, "an object")
    }

    fn placeholder() -> Option<Self> {
        Some(Self::new())
    }
}

impl ToJs for str {
    fn to_js(&self) -> JsValue {
        JsValue::String(self.to_owned())
    }

    fn is_placeholder(&self) -> bool {
        self == UNDEFINED_TEXT
    }
}

impl ToJs for String {
    fn to_js(&self) -> JsValue {
        JsValue::String(self.clone())
    }

    fn into_js(self) -> JsValue {
        JsValue::String(self)
    }

    fn is_placeholder(&self) -> bool {
        self == UNDEFINED_TEXT
    }
}

impl FromJs for String {
    fn from_js(value: JsValue) -> Result<Self> {
        match value {
            JsValue::String(value) => Ok(value),
            value => Err(mismatch("a string", &value)),
        }
    }

    fn placeholder() -> Option<Self> {
        Some(UNDEFINED_TEXT.to_owned())
    }
}

impl ToJs for bool {
    fn to_js(&self) -> JsValue {
        JsValue::Bool(*self)
    }

    fn is_placeholder(&self) -> bool {
        !self
    }
}

impl FromJs for bool {
    fn from_js(value: JsValue) -> Result<Self> {
        value.as_bool().ok_or_else(|| mismatch("a boolean", &value))
    }

    fn placeholder() -> Option<Self> {
        Some(false)
    }
}

impl ToJs for f64 {
    fn to_js(&self) -> JsValue {
        JsValue::Number(*self)
    }

    fn is_placeholder(&self) -> bool {
        self.to_bits() == UNDEFINED_NUMBER
    }
}

impl FromJs for f64 {
    fn from_js(value: JsValue) -> Result<Self> {
        value.as_f64().ok_or_else(|| mismatch("a number", &value))
    }

    fn placeholder() -> Option<Self> {
        Some(Self::from_bits(UNDEFINED_NUMBER))
    }
}

macro_rules! integers {
    ($($kind:ty),*) => {$(
        impl ToJs for $kind {
            fn to_js(&self) -> JsValue {
                JsValue::Number(*self as f64)
            }

            fn is_placeholder(&self) -> bool {
                *self == 0
            }
        }

        impl FromJs for $kind {
            fn from_js(value: JsValue) -> Result<Self> {
                let number = value.as_f64().ok_or_else(|| mismatch("a number", &value))?;
                let integer = number as Self;
                if integer as f64 == number {
                    Ok(integer)
                } else {
                    Err(Error::type_error(format!(concat!("{} does not fit ", stringify!($kind)), number)))
                }
            }

            fn placeholder() -> Option<Self> {
                Some(0)
            }
        }
    )*};
}

integers!(i32, u32, i64, u64, u16, i16, usize);

impl ToJs for JsDate {
    fn to_js(&self) -> JsValue {
        JsValue::Date(*self)
    }

    fn is_placeholder(&self) -> bool {
        *self == UNDEFINED_DATE
    }
}

impl FromJs for JsDate {
    fn from_js(value: JsValue) -> Result<Self> {
        match value {
            JsValue::Date(value) => Ok(value),
            value => Err(mismatch("a Date", &value)),
        }
    }

    fn placeholder() -> Option<Self> {
        Some(UNDEFINED_DATE)
    }
}

impl ToJs for () {
    fn to_js(&self) -> JsValue {
        JsValue::Undefined
    }
}

impl FromJs for () {
    fn from_js(_: JsValue) -> Result<Self> {
        Ok(())
    }
}

impl ToJs for Bytes {
    fn to_js(&self) -> JsValue {
        tagged("$bytes", STANDARD.encode(self))
    }

    fn is_placeholder(&self) -> bool {
        self.is_empty()
    }
}

impl FromJs for Bytes {
    fn from_js(value: JsValue) -> Result<Self> {
        untag(&value, "$bytes")
            .and_then(JsValue::as_str)
            .and_then(|encoded| STANDARD.decode(encoded).ok())
            .map(Self::from)
            .ok_or_else(|| mismatch("bytes", &value))
    }

    fn placeholder() -> Option<Self> {
        Some(Self::new())
    }
}

impl<T: ToJs> ToJs for Option<T> {
    fn to_js(&self) -> JsValue {
        self.as_ref().map_or(JsValue::Null, ToJs::to_js)
    }

    fn into_js(self) -> JsValue {
        self.map_or(JsValue::Null, ToJs::into_js)
    }

    fn is_placeholder(&self) -> bool {
        self.as_ref().is_none_or(ToJs::is_placeholder)
    }
}

impl<T: FromJs> FromJs for Option<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        match value {
            JsValue::Undefined | JsValue::Null => Ok(None),
            value => T::from_js(value).map(Some),
        }
    }
}

impl<T: ToJs> ToJs for [T] {
    fn to_js(&self) -> JsValue {
        JsValue::Array(self.iter().map(ToJs::to_js).collect())
    }

    fn is_placeholder(&self) -> bool {
        self.is_empty()
    }
}

impl<T: ToJs> ToJs for Vec<T> {
    fn to_js(&self) -> JsValue {
        self.as_slice().to_js()
    }

    fn into_js(self) -> JsValue {
        JsValue::Array(self.into_iter().map(ToJs::into_js).collect())
    }

    fn is_placeholder(&self) -> bool {
        self.is_empty()
    }
}

impl<T: FromJs> FromJs for Vec<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        match value {
            JsValue::Array(values) => values.into_iter().map(|value| decode(Some(value))).collect(),
            value => Err(mismatch("an array", &value)),
        }
    }

    fn placeholder() -> Option<Self> {
        Some(Self::new())
    }
}

impl<T: ToJs> ToJs for IndexMap<String, T> {
    fn to_js(&self) -> JsValue {
        JsValue::Object(self.iter().map(|(key, value)| (key.as_str(), value.to_js())).collect())
    }

    fn into_js(self) -> JsValue {
        JsValue::Object(self.into_iter().map(|(key, value)| (key, value.into_js())).collect())
    }

    fn is_placeholder(&self) -> bool {
        self.is_empty()
    }
}

impl<T: FromJs> FromJs for IndexMap<String, T> {
    fn from_js(value: JsValue) -> Result<Self> {
        let object = open(value, "an object")?;
        object
            .iter()
            .map(|(key, value)| Ok((key.to_owned(), within(T::from_js(value.clone()), "record", key)?)))
            .collect()
    }

    fn placeholder() -> Option<Self> {
        Some(Self::new())
    }
}

macro_rules! tuples {
    ($(($($name:ident $index:tt),+) $length:literal;)*) => {$(
        impl<$($name: ToJs),+> ToJs for ($($name,)+) {
            fn to_js(&self) -> JsValue {
                JsValue::Array(vec![$(self.$index.to_js()),+].into())
            }
        }

        impl<$($name: FromJs),+> FromJs for ($($name,)+) {
            fn from_js(value: JsValue) -> Result<Self> {
                let JsValue::Array(values) = value else {
                    return Err(mismatch("a tuple", &value));
                };
                let mut values = values.into_iter();
                Ok(($(within(decode::<$name>(values.next()), "tuple", stringify!($index))?,)+))
            }
        }
    )*};
}

tuples! {
    (A 0) 1;
    (A 0, B 1) 2;
    (A 0, B 1, C 2) 3;
    (A 0, B 1, C 2, D 3) 4;
    (A 0, B 1, C 2, D 3, E 4) 5;
}

pub fn encode_error(error: &Error) -> JsValue {
    #[cfg(feature = "bridge")]
    if let Some(reference) = error.foreign_ref() {
        return crate::bridge::reference(reference.0);
    }
    let mut encoded = JsObject::new().with("kind", error.class()).with("message", error.message());
    if error.name() != error.class() {
        encoded.insert("name", error.name());
    }
    if let Some(code) = error.code() {
        encoded.insert("code", code);
    }
    if let Some(http) = error.http_body() {
        encoded.insert("http", JsObject::new().with("status", http.status).with("body", http.body.clone()));
    }
    if let Some(status) = error.upstream_status() {
        encoded.insert("status", status);
    }
    let mut own = error.fields().clone();
    if !error.errors().is_empty() {
        own.insert("errors", error.errors().iter().map(encode_error).collect::<Vec<_>>());
    }
    if !own.is_empty() {
        encoded.insert("own", own);
    }
    if let Some(cause) = error.cause() {
        encoded.insert("cause", encode_error(cause));
    }
    tagged("$err", encoded)
}

impl ToJs for Error {
    fn to_js(&self) -> JsValue {
        encode_error(self)
    }
}

#[cfg(feature = "bridge")]
impl FromJs for Error {
    fn from_js(value: JsValue) -> Result<Self> {
        Ok(crate::bridge::decode_error(value))
    }
}
