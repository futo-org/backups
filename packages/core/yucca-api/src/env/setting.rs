use js_compat::{JsDate, JsValue};

use super::NodeEnv;

/// Settings are validated at startup. A spec may still unset one, which JavaScript then reads as a falsy value.
pub trait Setting {
    fn read(value: JsValue) -> Self;
}

impl Setting for String {
    fn read(value: JsValue) -> Self {
        Option::read(value).unwrap_or_default()
    }
}

impl Setting for Option<String> {
    fn read(value: JsValue) -> Self {
        match value {
            JsValue::String(text) => Some(text),
            _ => None,
        }
    }
}

impl Setting for f64 {
    fn read(value: JsValue) -> Self {
        value.as_f64().unwrap_or(f64::NAN)
    }
}

impl Setting for Option<f64> {
    fn read(value: JsValue) -> Self {
        value.as_f64()
    }
}

impl Setting for bool {
    fn read(value: JsValue) -> Self {
        value.as_bool().unwrap_or(false)
    }
}

impl Setting for Option<JsDate> {
    fn read(value: JsValue) -> Self {
        match value {
            JsValue::Date(date) => Some(date),
            _ => None,
        }
    }
}

impl Setting for Vec<String> {
    fn read(value: JsValue) -> Self {
        let entries = value.as_array().unwrap_or_default();
        entries.iter().filter_map(JsValue::as_str).map(str::to_owned).collect()
    }
}

impl Setting for NodeEnv {
    fn read(value: JsValue) -> Self {
        value.as_str().and_then(Self::parse).unwrap_or(Self::Development)
    }
}

macro_rules! variables {
    ($name:ident { $($method:ident: $kind:ty = $variable:literal,)* }) => {
        #[derive(Clone, Copy)]
        pub struct $name<'a>(&'a dyn ::component::EnvSource);

        impl<'a> From<&'a dyn ::component::EnvSource> for $name<'a> {
            fn from(source: &'a dyn ::component::EnvSource) -> Self {
                Self(source)
            }
        }

        impl<'a> $name<'a> {
            pub fn new(ctx: &'a ::component::Ctx) -> Self {
                Self(&*ctx.env)
            }

            $(
                pub fn $method(&self) -> $kind {
                    $crate::env::setting::Setting::read(self.0.get($variable))
                }
            )*
        }
    };
}

pub(super) use variables;
