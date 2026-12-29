use std::ops::{Deref, DerefMut};

use indexmap::{IndexMap, IndexSet};
use js_compat::{JsObject, JsValue, Origin};

use crate::model::{tagged, untag};
use crate::{Error, FromJs, Result, ToJs};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Maybe<T> {
    #[default]
    Absent,
    Undefined,
    Null,
    Value(T),
}

impl<T> Maybe<T> {
    pub fn or_undefined(value: Option<T>) -> Self {
        value.map_or(Self::Undefined, Self::Value)
    }

    pub fn or_null(value: Option<T>) -> Self {
        value.map_or(Self::Null, Self::Value)
    }

    pub fn or_absent(value: Option<T>) -> Self {
        value.map_or(Self::Absent, Self::Value)
    }

    pub fn is_absent(&self) -> bool {
        matches!(self, Self::Absent)
    }

    pub fn is_undefined(&self) -> bool {
        matches!(self, Self::Absent | Self::Undefined)
    }

    pub fn is_null(&self) -> bool {
        matches!(self, Self::Null)
    }

    pub fn as_ref(&self) -> Maybe<&T> {
        match self {
            Self::Absent => Maybe::Absent,
            Self::Undefined => Maybe::Undefined,
            Self::Null => Maybe::Null,
            Self::Value(value) => Maybe::Value(value),
        }
    }

    pub fn map<U>(self, change: impl FnOnce(T) -> U) -> Maybe<U> {
        match self {
            Self::Absent => Maybe::Absent,
            Self::Undefined => Maybe::Undefined,
            Self::Null => Maybe::Null,
            Self::Value(value) => Maybe::Value(change(value)),
        }
    }

    pub fn defined(self) -> Option<Option<T>> {
        match self {
            Self::Absent | Self::Undefined => None,
            Self::Null => Some(None),
            Self::Value(value) => Some(Some(value)),
        }
    }

    pub fn value(self) -> Option<T> {
        match self {
            Self::Value(value) => Some(value),
            _ => None,
        }
    }
}

impl<T> From<T> for Maybe<T> {
    fn from(value: T) -> Self {
        Self::Value(value)
    }
}

impl<T: ToJs> ToJs for Maybe<T> {
    fn to_js(&self) -> JsValue {
        match self {
            Self::Absent | Self::Undefined => JsValue::Undefined,
            Self::Null => JsValue::Null,
            Self::Value(value) => value.to_js(),
        }
    }

    fn into_js(self) -> JsValue {
        match self {
            Self::Absent | Self::Undefined => JsValue::Undefined,
            Self::Null => JsValue::Null,
            Self::Value(value) => value.into_js(),
        }
    }

    fn is_absent(&self) -> bool {
        matches!(self, Self::Absent)
    }

    fn is_placeholder(&self) -> bool {
        match self {
            Self::Absent | Self::Undefined => true,
            Self::Null => false,
            Self::Value(value) => value.is_placeholder(),
        }
    }
}

impl<T: FromJs> FromJs for Maybe<T> {
    const MAY_BE_MISSING: bool = true;

    fn from_js(value: JsValue) -> Result<Self> {
        match value {
            JsValue::Undefined => Ok(Self::Undefined),
            JsValue::Null => Ok(Self::Null),
            value => T::from_js(value).map(Self::Value),
        }
    }

    fn from_missing() -> Result<Self> {
        Ok(Self::Absent)
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Foreign<T> {
    value: T,
    origin: Origin,
}

impl<T> Foreign<T> {
    pub fn into_inner(self) -> T {
        self.value
    }

    /// The same object, read as another type.
    pub fn map<U>(self, read: impl FnOnce(T) -> U) -> Foreign<U> {
        Foreign { value: read(self.value), origin: self.origin }
    }
}

impl<T> From<T> for Foreign<T> {
    fn from(value: T) -> Self {
        Self { value, origin: Origin::default() }
    }
}

impl<T> Deref for Foreign<T> {
    type Target = T;

    fn deref(&self) -> &T {
        &self.value
    }
}

impl<T> DerefMut for Foreign<T> {
    fn deref_mut(&mut self) -> &mut T {
        self.origin = Origin::default();
        &mut self.value
    }
}

impl<T: ToJs> ToJs for Foreign<T> {
    fn to_js(&self) -> JsValue {
        self.reference().unwrap_or_else(|| self.value.to_js())
    }

    fn into_js(self) -> JsValue {
        self.reference().unwrap_or_else(|| self.value.into_js())
    }

    fn is_placeholder(&self) -> bool {
        self.value.is_placeholder()
    }
}

impl<T> Foreign<T> {
    #[cfg(feature = "bridge")]
    fn reference(&self) -> Option<JsValue> {
        self.origin.reference().map(crate::bridge::reference)
    }

    #[cfg(not(feature = "bridge"))]
    fn reference(&self) -> Option<JsValue> {
        None
    }
}

impl<T: FromJs> FromJs for Foreign<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        let origin = value.as_object().map(JsObject::origin).unwrap_or_default();
        Ok(Self { value: T::from_js(value)?, origin })
    }

    fn placeholder() -> Option<Self> {
        T::placeholder().map(Self::from)
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Rest {
    #[cfg(feature = "bridge")]
    unread: JsObject,
    #[cfg(feature = "bridge")]
    unset: Vec<(&'static str, bool)>,
}

#[cfg(not(feature = "bridge"))]
impl Rest {
    pub fn with(self, _: &str, _: &impl ToJs) -> Self {
        self
    }

    pub fn without(self, _: &[&str]) -> Self {
        self
    }

    #[inline(always)]
    pub fn skips(&self, _: &str, _: &impl ToJs) -> bool {
        false
    }

    #[inline(always)]
    pub fn note(&mut self, _: &'static str, _: Option<&JsValue>) {}

    #[inline(always)]
    pub fn absorb(&mut self, _: JsObject, _: &[&str]) {}

    #[inline(always)]
    pub fn spread(&self, _: &mut JsObject) {}
}

#[cfg(feature = "bridge")]
impl Rest {
    pub fn with(mut self, name: &str, value: &impl ToJs) -> Self {
        self.unread.insert(name, value.to_js());
        self
    }

    pub fn without(mut self, names: &[&str]) -> Self {
        self.unset.retain(|(name, _)| !names.contains(name));
        if self.unread.iter().any(|(name, _)| names.contains(&name)) {
            for name in names {
                self.unread.remove(name);
            }
        }
        self
    }

    pub fn skips(&self, name: &str, value: &impl ToJs) -> bool {
        self.unset.iter().any(|(unset, _)| *unset == name) && value.is_placeholder()
    }

    pub fn note(&mut self, name: &'static str, value: Option<&JsValue>) {
        if crate::bridge::active() && value.is_none_or(JsValue::is_undefined) {
            self.unset.push((name, value.is_some()));
        }
    }

    pub fn absorb(&mut self, object: JsObject, declared: &[&str]) {
        if crate::bridge::active() {
            self.unread =
                object.iter().filter(|(name, _)| !declared.contains(name)).map(|(k, v)| (k, v.clone())).collect();
        }
    }

    pub fn spread(&self, object: &mut JsObject) {
        let undefined = self.unset.iter().filter(|(_, present)| *present).map(|(name, _)| *name);
        for name in undefined.filter(|name| !object.contains_key(name)).collect::<Vec<_>>() {
            object.insert(name, JsValue::Undefined);
        }
        for (name, value) in self.unread.iter() {
            if !object.contains_key(name) {
                object.insert(name, value.clone());
            }
        }
    }
}

/// What a log call takes: an error, which a logger serializes in its own way, or any other value.
#[derive(Clone, Debug)]
pub enum LogValue {
    Error(Error),
    Value(JsValue),
}

impl From<Error> for LogValue {
    fn from(error: Error) -> Self {
        Self::Error(error)
    }
}

impl From<&Error> for LogValue {
    fn from(error: &Error) -> Self {
        Self::Error(error.clone())
    }
}

impl<T: Into<JsValue>> From<T> for LogValue {
    fn from(value: T) -> Self {
        Self::Value(value.into())
    }
}

impl ToJs for LogValue {
    fn to_js(&self) -> JsValue {
        match self {
            Self::Error(error) => error.to_js(),
            Self::Value(value) => value.clone(),
        }
    }
}

impl FromJs for LogValue {
    #[cfg(feature = "bridge")]
    fn from_js(value: JsValue) -> Result<Self> {
        if untag(&value, "$err").is_some() {
            return Error::from_js(value).map(Self::Error);
        }
        Ok(Self::Value(value))
    }

    #[cfg(not(feature = "bridge"))]
    fn from_js(value: JsValue) -> Result<Self> {
        Ok(Self::Value(value))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct JsUrl(pub String);

impl ToJs for JsUrl {
    fn to_js(&self) -> JsValue {
        tagged("$url", self.0.as_str())
    }

    fn is_placeholder(&self) -> bool {
        self.0.is_placeholder()
    }
}

impl JsUrl {
    /// Specs stand a promise or an object with a `href` in for a URL.
    #[cfg(feature = "bridge")]
    fn from_other(value: JsValue) -> Result<Self> {
        let promise = untag(&value, "$promise").and_then(JsValue::as_object);
        match promise.and_then(|promise| promise.origin().reference()) {
            Some(reference) => Ok(Self(format!("\u{E000}ref:{reference}"))),
            None => match value.get("href") {
                Some(href) => Self::from_js(href.clone()),
                None => String::from_js(value).map(Self),
            },
        }
    }

    #[cfg(not(feature = "bridge"))]
    fn from_other(value: JsValue) -> Result<Self> {
        String::from_js(value).map(Self)
    }
}

impl FromJs for JsUrl {
    fn from_js(value: JsValue) -> Result<Self> {
        match untag(&value, "$url") {
            Some(JsValue::String(href)) => Ok(Self(href.clone())),
            _ => Self::from_other(value),
        }
    }

    fn placeholder() -> Option<Self> {
        String::placeholder().map(Self)
    }
}

macro_rules! collection {
    ($name:ident<$($parameter:ident),*>, $inner:ty) => {
        #[derive(Clone, Debug)]
        pub struct $name<$($parameter),*>(pub $inner);

        impl<$($parameter),*> Default for $name<$($parameter),*> {
            fn default() -> Self {
                Self(<$inner>::default())
            }
        }

        impl<$($parameter),*> Deref for $name<$($parameter),*> {
            type Target = $inner;

            fn deref(&self) -> &Self::Target {
                &self.0
            }
        }

        impl<$($parameter),*> DerefMut for $name<$($parameter),*> {
            fn deref_mut(&mut self) -> &mut Self::Target {
                &mut self.0
            }
        }
    };
}

collection!(JsMap<K, V>, IndexMap<K, V>);
collection!(JsSet<T>, IndexSet<T>);

impl<K: ToJs, V: ToJs> ToJs for JsMap<K, V> {
    fn to_js(&self) -> JsValue {
        let entries = self.0.iter().map(|(key, value)| JsValue::Array(vec![key.to_js(), value.to_js()].into()));
        tagged("$map", JsValue::Array(entries.collect()))
    }

    fn is_placeholder(&self) -> bool {
        self.0.is_empty()
    }
}

impl<K: FromJs + std::hash::Hash + Eq, V: FromJs> FromJs for JsMap<K, V> {
    fn from_js(value: JsValue) -> Result<Self> {
        let entries = untag(&value, "$map").and_then(JsValue::as_array).ok_or_else(|| expected("Map", &value))?;
        let entry = |pair: &JsValue| match pair.as_array() {
            Some([key, value]) => Ok((K::from_js(key.clone())?, V::from_js(value.clone())?)),
            _ => Err(expected("Map entry", pair)),
        };
        entries.iter().map(entry).collect::<Result<_>>().map(Self)
    }

    fn placeholder() -> Option<Self> {
        Some(Self::default())
    }
}

impl<T: ToJs> ToJs for JsSet<T> {
    fn to_js(&self) -> JsValue {
        tagged("$set", JsValue::Array(self.0.iter().map(ToJs::to_js).collect()))
    }

    fn is_placeholder(&self) -> bool {
        self.0.is_empty()
    }
}

impl<T: FromJs + std::hash::Hash + Eq> FromJs for JsSet<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        let entries = untag(&value, "$set").and_then(JsValue::as_array).ok_or_else(|| expected("Set", &value))?;
        entries.iter().cloned().map(T::from_js).collect::<Result<_>>().map(Self)
    }

    fn placeholder() -> Option<Self> {
        Some(Self::default())
    }
}

fn expected(kind: &str, value: &JsValue) -> Error {
    crate::model::mismatch(kind, value)
}
