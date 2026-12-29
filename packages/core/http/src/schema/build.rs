use std::sync::{Arc, LazyLock};

use js_compat::{JsObject, JsValue, Zone, parse_date, utf16};

use super::check::{Bag, Check, CheckKind, Refinement};
use super::pattern::Pattern;
use super::{Inner, Kind, Schema, patterns};

const TRUTHY: [&str; 6] = ["true", "1", "yes", "on", "y", "enabled"];
const FALSY: [&str; 6] = ["false", "0", "no", "off", "n", "disabled"];

macro_rules! shared_pattern {
    ($($name:ident = $source:expr;)*) => {
        $(static $name: LazyLock<Arc<Pattern>> = LazyLock::new(|| Arc::new(Pattern::new($source, "")));)*
    };
}

shared_pattern! {
    EMAIL = patterns::EMAIL;
    UUID = patterns::UUID;
    GUID = patterns::GUID;
    DATE = patterns::DATE;
    DATETIME = patterns::DATETIME;
    DATETIME_OFFSET = patterns::DATETIME_OFFSET;
}

fn schema(kind: Kind) -> Schema {
    checked(kind, Vec::new())
}

fn checked(kind: Kind, checks: Vec<CheckKind>) -> Schema {
    let checks: Vec<Check> = checks.into_iter().map(Check::new).collect();
    let mut bag = Bag::default();
    checks.iter().for_each(|check| bag.attach(check));
    Schema(Arc::new(Inner { kind, checks, message: None, meta: JsObject::new(), parent: None, bag }))
}

fn text_format(name: &'static str, pattern: &Arc<Pattern>, matcher: fn(&str) -> bool) -> Schema {
    let format = CheckKind::Format { name, pattern: pattern.clone(), matcher: Some(matcher) };
    checked(Kind::String { coerce: false }, vec![format])
}

pub fn string() -> Schema {
    schema(Kind::String { coerce: false })
}

pub fn email() -> Schema {
    text_format("email", &EMAIL, patterns::is_email)
}

pub fn uuid() -> Schema {
    text_format("uuid", &UUID, patterns::is_uuid)
}

pub fn guid() -> Schema {
    text_format("guid", &GUID, patterns::is_guid)
}

pub fn iso_date() -> Schema {
    text_format("date", &DATE, patterns::is_date)
}

pub fn iso_datetime() -> Schema {
    text_format("datetime", &DATETIME, patterns::is_datetime)
}

pub fn iso_datetime_offset() -> Schema {
    text_format("datetime", &DATETIME_OFFSET, patterns::is_datetime_offset)
}

pub fn url() -> Schema {
    checked(Kind::String { coerce: false }, vec![CheckKind::Url { http_only: false }])
}

pub fn http_url() -> Schema {
    checked(Kind::String { coerce: false }, vec![CheckKind::Url { http_only: true }])
}

pub fn number() -> Schema {
    schema(Kind::Number { coerce: false })
}

pub fn int() -> Schema {
    checked(Kind::Number { coerce: false }, vec![CheckKind::SafeInteger])
}

pub fn boolean() -> Schema {
    schema(Kind::Boolean { coerce: false })
}

pub fn date() -> Schema {
    schema(Kind::Date)
}

pub fn null() -> Schema {
    schema(Kind::Null)
}

pub fn unknown() -> Schema {
    schema(Kind::Unknown)
}

pub fn any() -> Schema {
    schema(Kind::Any)
}

pub fn never() -> Schema {
    schema(Kind::Never)
}

pub fn coerce_string() -> Schema {
    schema(Kind::String { coerce: true })
}

pub fn coerce_number() -> Schema {
    schema(Kind::Number { coerce: true })
}

pub fn coerce_boolean() -> Schema {
    schema(Kind::Boolean { coerce: true })
}

pub fn enumeration<V: Into<JsValue>>(values: impl IntoIterator<Item = V>) -> Schema {
    schema(Kind::Enum(values.into_iter().map(Into::into).collect()))
}

pub fn literal(value: impl Into<JsValue>) -> Schema {
    schema(Kind::Literal(vec![value.into()]))
}

pub fn literals<V: Into<JsValue>>(values: impl IntoIterator<Item = V>) -> Schema {
    schema(Kind::Literal(values.into_iter().map(Into::into).collect()))
}

pub fn array(element: Schema) -> Schema {
    schema(Kind::Array(element))
}

fn object_with<K: Into<Box<str>>>(shape: impl IntoIterator<Item = (K, Schema)>, catchall: Option<Schema>) -> Schema {
    schema(Kind::Object { shape: ordered(shape), catchall })
}

fn ordered<K: Into<Box<str>>>(shape: impl IntoIterator<Item = (K, Schema)>) -> Vec<(Box<str>, Schema)> {
    let mut entries: Vec<(Box<str>, Schema)> = Vec::new();
    for (key, schema) in shape {
        let key = key.into();
        match entries.iter_mut().find(|(known, _)| *known == key) {
            Some(entry) => entry.1 = schema,
            None => entries.push((key, schema)),
        }
    }
    entries
}

pub fn object<K: Into<Box<str>>>(shape: impl IntoIterator<Item = (K, Schema)>) -> Schema {
    object_with(shape, None)
}

pub fn strict_object<K: Into<Box<str>>>(shape: impl IntoIterator<Item = (K, Schema)>) -> Schema {
    object_with(shape, Some(never()))
}

pub fn loose_object<K: Into<Box<str>>>(shape: impl IntoIterator<Item = (K, Schema)>) -> Schema {
    object_with(shape, Some(unknown()))
}

pub fn record(key: Schema, value: Schema) -> Schema {
    schema(Kind::Record { key, value })
}

pub fn union(options: impl IntoIterator<Item = Schema>) -> Schema {
    schema(Kind::Union { options: options.into_iter().collect() })
}

/// Panics when an option has no literal values for `key`, or when two options share one.
pub fn discriminated_union(key: &str, options: impl IntoIterator<Item = Schema>) -> Schema {
    let options: Vec<Schema> = options.into_iter().collect();
    let mut cases: Vec<(JsValue, usize)> = Vec::new();
    for (index, option) in options.iter().enumerate() {
        let values = option.property_values(key).filter(|values| !values.is_empty());
        for value in values.unwrap_or_else(|| panic!("Invalid discriminated union option at index \"{index}\"")) {
            assert!(!cases.iter().any(|(known, _)| *known == value), "Duplicate discriminator value {value:?}");
            cases.push((value, index));
        }
    }
    schema(Kind::Discriminated { key: key.into(), options, cases })
}

pub fn codec(
    input: Schema,
    output: Schema,
    decode: impl Fn(JsValue) -> JsValue + Send + Sync + 'static,
    encode: impl Fn(JsValue) -> JsValue + Send + Sync + 'static,
) -> Schema {
    schema(Kind::Codec {
        input,
        output,
        decode: Arc::new(move |value| Ok(decode(value))),
        encode: Arc::new(move |value| Ok(encode(value))),
    })
}

/// The `isoDatetimeToDate` codec of `@common/server`.
pub fn iso_datetime_to_date() -> Schema {
    codec(
        iso_datetime_offset(),
        date(),
        |value| {
            let date = value.as_str().and_then(|text| parse_date(text, &Zone::utc()));
            date.map_or(JsValue::Undefined, JsValue::from)
        },
        |value| match value {
            JsValue::Date(date) => date.to_iso_string().into(),
            other => other,
        },
    )
    .meta(JsObject::new().with("example", "2024-01-01T00:00:00.000Z"))
}

/// The `singleLineText` schema of `@common/server`.
pub fn single_line_text() -> Schema {
    let is_single_line = |value: &JsValue| !value.as_str().unwrap_or_default().contains(char::is_control);
    string().trim().refine(is_single_line).error("Must not contain control characters")
}

pub fn stringbool() -> Schema {
    schema(Kind::Codec {
        input: string(),
        output: boolean(),
        decode: Arc::new(|value| {
            let text = utf16::to_lower_case(value.as_str().unwrap_or_default());
            match (TRUTHY.contains(&text.as_str()), FALSY.contains(&text.as_str())) {
                (true, _) => Ok(true.into()),
                (_, true) => Ok(false.into()),
                _ => {
                    let values: Vec<&str> = TRUTHY.into_iter().chain(FALSY).collect();
                    let fields = JsObject::new()
                        .with("code", "invalid_value")
                        .with("expected", "stringbool")
                        .with("values", values);
                    Err(Box::new((value, fields)))
                }
            }
        }),
        encode: Arc::new(|value| Ok(if value.as_bool() == Some(true) { "true" } else { "false" }.into())),
    })
}

fn escape_regex(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        if ".*+?^${}()|[]\\".contains(character) {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
}

impl Schema {
    fn derive(&self, change: impl FnOnce(&mut Inner)) -> Self {
        let mut inner = Inner { parent: Some(self.clone()), meta: JsObject::new(), ..(*self.0).clone() };
        change(&mut inner);
        Self(Arc::new(inner))
    }

    fn check(&self, kind: CheckKind) -> Self {
        self.derive(|inner| {
            let check = Check::new(kind);
            inner.bag.attach(&check);
            inner.checks.push(check);
        })
    }

    fn check_pattern(&self, kind: fn(Arc<str>, Arc<Pattern>) -> CheckKind, text: &str, pattern: &str) -> Self {
        self.check(kind(text.into(), Arc::new(Pattern::new(pattern, ""))))
    }

    /// Sets the `error` of the check added last, or of the schema when it has no check of its own.
    /// It stands for the message parameter in `z.string().min(1, 'message')` and `z.email('message')`.
    pub fn error(self, message: &str) -> Self {
        let mut inner = Arc::unwrap_or_clone(self.0);
        let message: Arc<str> = message.into();
        let is_factory = inner.parent.is_none();
        if let Some(check) = inner.checks.last_mut() {
            check.message = Some(message.clone());
        }
        if is_factory {
            inner.message = Some(message);
        }
        Self(Arc::new(inner))
    }

    /// Sets the `path` of the refinement added last.
    pub fn error_path<P: Into<JsValue>>(self, segments: impl IntoIterator<Item = P>) -> Self {
        let mut inner = Arc::unwrap_or_clone(self.0);
        if let Some(Check { kind: CheckKind::Refine { path, .. }, .. }) = inner.checks.last_mut() {
            *path = segments.into_iter().map(Into::into).collect();
        }
        Self(Arc::new(inner))
    }

    /// Sets `abort: true` on the check added last.
    pub fn abort(self) -> Self {
        let mut inner = Arc::unwrap_or_clone(self.0);
        if let Some(check) = inner.checks.last_mut() {
            check.abort = true;
        }
        Self(Arc::new(inner))
    }

    fn bound(&self, length: fn(f64) -> CheckKind, number: CheckKind, limit: f64) -> Self {
        self.check(if matches!(self.0.kind, Kind::Number { .. }) { number } else { length(limit) })
    }

    pub fn min(&self, limit: impl Into<f64>) -> Self {
        let limit = limit.into();
        self.bound(CheckKind::MinLength, CheckKind::Greater { limit, inclusive: true }, limit)
    }

    pub fn max(&self, limit: impl Into<f64>) -> Self {
        let limit = limit.into();
        self.bound(CheckKind::MaxLength, CheckKind::Less { limit, inclusive: true }, limit)
    }

    pub fn length(&self, length: impl Into<f64>) -> Self {
        self.check(CheckKind::Length(length.into()))
    }

    pub fn nonempty(&self) -> Self {
        self.check(CheckKind::MinLength(1.0))
    }

    pub fn gt(&self, limit: impl Into<f64>) -> Self {
        self.check(CheckKind::Greater { limit: limit.into(), inclusive: false })
    }

    pub fn lt(&self, limit: impl Into<f64>) -> Self {
        self.check(CheckKind::Less { limit: limit.into(), inclusive: false })
    }

    pub fn positive(&self) -> Self {
        self.gt(0)
    }

    pub fn nonnegative(&self) -> Self {
        self.check(CheckKind::Greater { limit: 0.0, inclusive: true })
    }

    pub fn multiple_of(&self, divisor: impl Into<f64>) -> Self {
        self.check(CheckKind::MultipleOf(divisor.into()))
    }

    pub fn integer(&self) -> Self {
        self.check(CheckKind::SafeInteger)
    }

    pub fn regex(&self, source: &str, flags: &str) -> Self {
        self.pattern(&Arc::new(Pattern::new(source, flags)))
    }

    pub fn pattern(&self, pattern: &Arc<Pattern>) -> Self {
        self.check(CheckKind::Format { name: "regex", pattern: pattern.clone(), matcher: None })
    }

    pub fn includes(&self, text: &str) -> Self {
        self.check_pattern(CheckKind::Includes, text, &escape_regex(text))
    }

    pub fn starts_with(&self, prefix: &str) -> Self {
        self.check_pattern(CheckKind::StartsWith, prefix, &format!("^{}.*", escape_regex(prefix)))
    }

    pub fn ends_with(&self, suffix: &str) -> Self {
        self.check_pattern(CheckKind::EndsWith, suffix, &format!(".*{}$", escape_regex(suffix)))
    }

    pub fn overwrite(&self, change: impl Fn(JsValue) -> JsValue + Send + Sync + 'static) -> Self {
        self.check(CheckKind::Overwrite(Arc::new(change)))
    }

    fn overwrite_text(&self, change: fn(&str) -> String) -> Self {
        self.overwrite(move |value| match &value {
            JsValue::String(text) => change(text).into(),
            _ => value,
        })
    }

    pub fn trim(&self) -> Self {
        self.overwrite_text(|text| js_compat::trim(text).to_owned())
    }

    pub fn to_lower_case(&self) -> Self {
        self.overwrite_text(utf16::to_lower_case)
    }

    pub fn to_upper_case(&self) -> Self {
        self.overwrite_text(utf16::to_upper_case)
    }

    pub fn refine(&self, test: impl Fn(&JsValue) -> bool + Send + Sync + 'static) -> Self {
        self.check(CheckKind::Refine { test: Arc::new(test), path: Vec::new() })
    }

    pub fn super_refine(&self, examine: impl Fn(&JsValue, &mut Refinement) + Send + Sync + 'static) -> Self {
        self.check(CheckKind::Examine(Arc::new(examine)))
    }

    pub fn meta(&self, meta: JsObject) -> Self {
        self.derive(|inner| inner.meta = meta)
    }

    pub fn describe(&self, description: &str) -> Self {
        self.meta(JsObject::new().with("description", description))
    }

    pub fn id(&self, id: &str) -> Self {
        self.meta(JsObject::new().with("id", id))
    }

    pub fn optional(&self) -> Self {
        schema(Kind::Optional(self.clone()))
    }

    pub fn nullable(&self) -> Self {
        schema(Kind::Nullable(self.clone()))
    }

    pub fn nullish(&self) -> Self {
        self.nullable().optional()
    }

    pub fn default(&self, value: impl Into<JsValue>) -> Self {
        schema(Kind::Default { inner: self.clone(), value: value.into() })
    }

    pub fn prefault(&self, value: impl Into<JsValue>) -> Self {
        schema(Kind::Prefault { inner: self.clone(), value: value.into() })
    }

    pub fn nonoptional(&self) -> Self {
        schema(Kind::NonOptional(self.clone()))
    }

    pub fn readonly(&self) -> Self {
        schema(Kind::Readonly(self.clone()))
    }

    pub fn array(&self) -> Self {
        array(self.clone())
    }

    pub fn or(&self, other: Schema) -> Self {
        union([self.clone(), other])
    }

    pub fn transform(&self, change: impl Fn(JsValue) -> JsValue + Send + Sync + 'static) -> Self {
        self.pipe(schema(Kind::Transform(Arc::new(change))))
    }

    pub fn pipe(&self, output: Schema) -> Self {
        schema(Kind::Pipe { input: self.clone(), output })
    }

    /// Entries of an object schema, for `z.object({ ...schema.shape, … })`.
    pub fn shape(&self) -> Vec<(Box<str>, Schema)> {
        self.object_parts().0.to_vec()
    }

    fn object_parts(&self) -> (&[(Box<str>, Schema)], Option<&Schema>) {
        match &self.0.kind {
            Kind::Object { shape, catchall } => (shape, catchall.as_ref()),
            _ => panic!("not an object schema"),
        }
    }

    fn reshape(&self, shape: Vec<(Box<str>, Schema)>) -> Self {
        object_with(shape, self.object_parts().1.cloned())
    }

    pub fn extend<K: Into<Box<str>>>(&self, shape: impl IntoIterator<Item = (K, Schema)>) -> Self {
        let mut entries = self.shape();
        entries.extend(shape.into_iter().map(|(key, schema)| (key.into(), schema)));
        self.reshape(entries)
    }

    /// `.safeExtend(shape)`: keeps the refinements.
    pub fn safe_extend<K: Into<Box<str>>>(&self, shape: impl IntoIterator<Item = (K, Schema)>) -> Self {
        let Self(extended) = self.extend(shape);
        Self(Arc::new(Inner { kind: extended.kind.clone(), parent: None, meta: JsObject::new(), ..(*self.0).clone() }))
    }

    pub fn pick(&self, keys: &[&str]) -> Self {
        let mut shape = self.shape();
        shape.retain(|(key, _)| keys.contains(&&**key));
        self.reshape(shape)
    }

    pub fn omit(&self, keys: &[&str]) -> Self {
        let mut shape = self.shape();
        shape.retain(|(key, _)| !keys.contains(&&**key));
        self.reshape(shape)
    }

    pub fn partial(&self) -> Self {
        self.reshape(self.shape().into_iter().map(|(key, schema)| (key, schema.optional())).collect())
    }

    pub fn partial_keys(&self, keys: &[&str]) -> Self {
        let relax = |(key, schema): (Box<str>, Schema)| {
            let schema = if keys.contains(&&*key) { schema.optional() } else { schema };
            (key, schema)
        };
        self.reshape(self.shape().into_iter().map(relax).collect())
    }

    pub fn catchall(&self, catchall: Schema) -> Self {
        let kind = Kind::Object { shape: self.shape(), catchall: Some(catchall) };
        Self(Arc::new(Inner { kind, parent: None, meta: JsObject::new(), ..(*self.0).clone() }))
    }

    pub fn strict(&self) -> Self {
        self.catchall(never())
    }

    pub fn loose(&self) -> Self {
        self.catchall(unknown())
    }

    pub fn exclude(&self, excluded: &[&str]) -> Self {
        self.filter_enum(|value| !excluded.contains(&value))
    }

    pub fn extract(&self, extracted: &[&str]) -> Self {
        self.filter_enum(|value| extracted.contains(&value))
    }

    fn filter_enum(&self, keep: impl Fn(&str) -> bool) -> Self {
        let Kind::Enum(values) = &self.0.kind else { panic!("not an enum schema") };
        enumeration(values.iter().filter(|value| value.as_str().is_some_and(&keep)).cloned())
    }

    /// The registered metadata, merged with what the schemas it was derived from register.
    pub(super) fn registered_meta(&self) -> JsObject {
        let mut meta = self.0.parent.as_ref().map(Schema::registered_meta).unwrap_or_default();
        meta.remove("id");
        meta.extend(self.0.meta.clone());
        meta
    }

    pub fn meta_id(&self) -> Option<String> {
        self.0.meta.get("id").and_then(JsValue::as_str).map(str::to_owned)
    }
}
