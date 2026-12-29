mod build;
mod check;
mod issue;
mod json_schema;
mod parse;
mod pattern;
mod patterns;
mod zod;

use std::sync::Arc;

use js_compat::{JsObject, JsValue};

pub use build::*;
pub use check::Refinement;
pub use issue::ZodError;
pub use json_schema::{Io, JsonSchemaError};
pub use pattern::Pattern;
pub use zod::Zod;

use check::{Bag, Check};

type Change = Arc<dyn Fn(JsValue) -> JsValue + Send + Sync>;
type Convert = Arc<dyn Fn(JsValue) -> Result<JsValue, Box<(JsValue, JsObject)>> + Send + Sync>;

/// A zod schema. Clones share identity, as references to one JavaScript object do.
#[derive(Clone)]
pub struct Schema(Arc<Inner>);

#[derive(Clone)]
struct Inner {
    kind: Kind,
    checks: Vec<Check>,
    message: Option<Arc<str>>,
    meta: JsObject,
    parent: Option<Schema>,
    bag: Bag,
}

#[derive(Clone)]
enum Kind {
    String { coerce: bool },
    Number { coerce: bool },
    Boolean { coerce: bool },
    Date,
    Null,
    Unknown,
    Any,
    Never,
    Enum(Vec<JsValue>),
    Literal(Vec<JsValue>),
    Array(Schema),
    Object { shape: Vec<(Box<str>, Schema)>, catchall: Option<Schema> },
    Record { key: Schema, value: Schema },
    Union { options: Vec<Schema> },
    Discriminated { key: Box<str>, options: Vec<Schema>, cases: Vec<(JsValue, usize)> },
    Optional(Schema),
    Nullable(Schema),
    Default { inner: Schema, value: JsValue },
    Prefault { inner: Schema, value: JsValue },
    NonOptional(Schema),
    Readonly(Schema),
    Transform(Change),
    Pipe { input: Schema, output: Schema },
    Codec { input: Schema, output: Schema, decode: Convert, encode: Convert },
}

impl Schema {
    /// `optin === 'optional'`
    fn accepts_absence(&self) -> bool {
        match &self.0.kind {
            Kind::Optional(_) | Kind::Default { .. } | Kind::Prefault { .. } | Kind::Transform(_) => true,
            Kind::Nullable(inner) | Kind::Readonly(inner) => inner.accepts_absence(),
            Kind::Pipe { input, .. } | Kind::Codec { input, .. } => input.accepts_absence(),
            Kind::Union { options } | Kind::Discriminated { options, .. } => {
                options.iter().any(Schema::accepts_absence)
            }
            _ => false,
        }
    }

    /// `optout === 'optional'`
    fn yields_absence(&self) -> bool {
        match &self.0.kind {
            Kind::Optional(_) => true,
            Kind::Nullable(inner) | Kind::Readonly(inner) => inner.yields_absence(),
            Kind::Pipe { output, .. } | Kind::Codec { output, .. } => output.yields_absence(),
            Kind::Union { options } | Kind::Discriminated { options, .. } => options.iter().any(Schema::yields_absence),
            _ => false,
        }
    }

    fn values(&self) -> Option<Vec<JsValue>> {
        match &self.0.kind {
            Kind::Enum(values) | Kind::Literal(values) => Some(values.clone()),
            Kind::Optional(inner) => inner.values().map(|values| with_value(values, JsValue::Undefined)),
            Kind::Nullable(inner) => inner.values().map(|values| with_value(values, JsValue::Null)),
            Kind::Default { inner, .. } | Kind::Prefault { inner, .. } | Kind::Readonly(inner) => inner.values(),
            Kind::NonOptional(inner) => {
                inner.values().map(|values| values.into_iter().filter(|value| !value.is_undefined()).collect())
            }
            Kind::Pipe { input, .. } | Kind::Codec { input, .. } => input.values(),
            Kind::Union { options } => {
                let values = options.iter().map(Schema::values).collect::<Option<Vec<_>>>()?;
                Some(values.into_iter().flatten().fold(Vec::new(), with_value))
            }
            _ => None,
        }
    }

    fn property_values(&self, key: &str) -> Option<Vec<JsValue>> {
        match &self.0.kind {
            Kind::Object { shape, .. } => shape.iter().find(|(name, _)| &**name == key)?.1.values(),
            Kind::Discriminated { options, .. } => {
                let values = options.iter().map(|option| option.property_values(key)).collect::<Option<Vec<_>>>()?;
                Some(values.into_iter().flatten().fold(Vec::new(), with_value))
            }
            Kind::Pipe { input, .. } | Kind::Codec { input, .. } => input.property_values(key),
            Kind::Readonly(inner) => inner.property_values(key),
            _ => None,
        }
    }
}

fn with_value(mut values: Vec<JsValue>, value: JsValue) -> Vec<JsValue> {
    if !values.contains(&value) {
        values.push(value);
    }
    values
}
