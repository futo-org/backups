use std::borrow::Cow;
use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JsError {
    pub name: &'static str,
    pub message: Cow<'static, str>,
}

impl JsError {
    pub fn new(name: &'static str, message: impl Into<Cow<'static, str>>) -> Self {
        Self { name, message: message.into() }
    }

    pub(crate) fn syntax(message: impl Into<Cow<'static, str>>) -> Self {
        Self::new("SyntaxError", message)
    }

    pub(crate) fn range(message: impl Into<Cow<'static, str>>) -> Self {
        Self::new("RangeError", message)
    }
}

impl fmt::Display for JsError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.name, self.message)
    }
}

impl std::error::Error for JsError {}
