use component::{Error, Result};
use js_compat::{JsDate, JsValue, stringify};

#[derive(Clone, Debug, PartialEq)]
pub enum SqlParam {
    Null,
    Text(String),
    Number(f64),
    Bool(bool),
    Timestamp(JsDate),
    Json(String),
}

impl SqlParam {
    /// The value as postgres.js binds it to a `json` or `jsonb` parameter. It declares a boolean or a date with its own
    /// type, which the server then refuses.
    pub fn json(value: &JsValue) -> Result<Self> {
        match value {
            JsValue::Null => Ok(Self::Null),
            JsValue::Bool(value) => Ok(Self::Bool(*value)),
            JsValue::Date(value) => Ok(Self::Timestamp(*value)),
            JsValue::Number(value) => Ok(Self::Number(*value)),
            value => stringify(value).map(Self::Json).ok_or_else(undefined_value),
        }
    }

    pub fn array<T: AsRef<str>>(values: impl IntoIterator<Item = T>) -> Self {
        let mut literal = String::from("{");
        for (index, value) in values.into_iter().enumerate() {
            if index > 0 {
                literal.push(',');
            }
            literal.push('"');
            for character in value.as_ref().chars() {
                if matches!(character, '"' | '\\') {
                    literal.push('\\');
                }
                literal.push(character);
            }
            literal.push('"');
        }
        literal.push('}');
        Self::Text(literal)
    }

    pub fn required<T: Into<SqlParam>>(value: Option<T>) -> Result<Self> {
        value.map(Into::into).ok_or_else(undefined_value)
    }
}

fn undefined_value() -> Error {
    Error::plain("UNDEFINED_VALUE: Undefined values are not allowed").with_code("UNDEFINED_VALUE")
}

impl From<&str> for SqlParam {
    fn from(value: &str) -> Self {
        Self::Text(value.to_owned())
    }
}

impl From<String> for SqlParam {
    fn from(value: String) -> Self {
        Self::Text(value)
    }
}

impl From<&String> for SqlParam {
    fn from(value: &String) -> Self {
        Self::Text(value.clone())
    }
}

impl From<bool> for SqlParam {
    fn from(value: bool) -> Self {
        Self::Bool(value)
    }
}

impl From<JsDate> for SqlParam {
    fn from(value: JsDate) -> Self {
        Self::Timestamp(value)
    }
}

impl From<f64> for SqlParam {
    fn from(value: f64) -> Self {
        Self::Number(value)
    }
}

macro_rules! from_integer {
    ($($kind:ty),*) => {$(
        impl From<$kind> for SqlParam {
            fn from(value: $kind) -> Self {
                Self::Number(value as f64)
            }
        }
    )*};
}

from_integer!(i32, i64, u32, u64);

impl<T: Into<SqlParam>> From<Option<T>> for SqlParam {
    fn from(value: Option<T>) -> Self {
        value.map_or(Self::Null, Into::into)
    }
}

#[macro_export]
macro_rules! params {
    ($($value:expr),* $(,)?) => {
        [$($crate::SqlParam::from($value)),*]
    };
}
