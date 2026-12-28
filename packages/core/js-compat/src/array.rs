use std::fmt;
use std::ops::{Deref, DerefMut};

use crate::{JsValue, deeper};

/// The items of a JavaScript array. It clones, compares and drops at any depth.
#[derive(Default)]
pub struct JsArray(Vec<JsValue>);

impl JsArray {
    pub fn into_vec(mut self) -> Vec<JsValue> {
        std::mem::take(&mut self.0)
    }
}

impl Clone for JsArray {
    fn clone(&self) -> Self {
        deeper(|| Self(self.0.clone()))
    }
}

impl PartialEq for JsArray {
    fn eq(&self, other: &Self) -> bool {
        deeper(|| self.0 == other.0)
    }
}

impl fmt::Debug for JsArray {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        deeper(|| self.0.fmt(formatter))
    }
}

impl Drop for JsArray {
    fn drop(&mut self) {
        deeper(|| self.0.clear());
    }
}

impl Deref for JsArray {
    type Target = Vec<JsValue>;

    fn deref(&self) -> &Vec<JsValue> {
        &self.0
    }
}

impl DerefMut for JsArray {
    fn deref_mut(&mut self) -> &mut Vec<JsValue> {
        &mut self.0
    }
}

impl From<Vec<JsValue>> for JsArray {
    fn from(values: Vec<JsValue>) -> Self {
        Self(values)
    }
}

impl FromIterator<JsValue> for JsArray {
    fn from_iter<I: IntoIterator<Item = JsValue>>(values: I) -> Self {
        Self(values.into_iter().collect())
    }
}

impl IntoIterator for JsArray {
    type Item = JsValue;
    type IntoIter = std::vec::IntoIter<JsValue>;

    fn into_iter(self) -> Self::IntoIter {
        self.into_vec().into_iter()
    }
}

impl<'a> IntoIterator for &'a JsArray {
    type Item = &'a JsValue;
    type IntoIter = std::slice::Iter<'a, JsValue>;

    fn into_iter(self) -> Self::IntoIter {
        self.0.iter()
    }
}

impl<'a> IntoIterator for &'a mut JsArray {
    type Item = &'a mut JsValue;
    type IntoIter = std::slice::IterMut<'a, JsValue>;

    fn into_iter(self) -> Self::IntoIter {
        self.0.iter_mut()
    }
}
