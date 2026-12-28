use component::Error;
use js_compat::{JsDate, JsObject, JsValue, Zone, deeper, number_to_string, parse_date, stringify, stringify_pretty};

use crate::js;

pub(crate) type Fields = &'static [(&'static str, Schema)];

#[derive(Clone, Copy)]
pub(crate) enum StringCheck {
    MinLength(usize),
    Regex(&'static str, fn(&str) -> bool),
    Refine(fn(&str) -> bool),
}

#[derive(Clone, Copy)]
pub(crate) enum NumberCheck {
    Int,
    Min(f64),
    Max(f64),
    RefineInteger,
}

#[derive(Clone, Copy)]
pub(crate) enum DefaultValue {
    False,
    EmptyArray,
    Text(&'static str),
    Number(f64),
}

#[derive(Clone, Copy)]
pub(crate) enum Schema {
    String(&'static [StringCheck]),
    CoercedString,
    Url,
    Number(&'static [NumberCheck]),
    CoercedNumber(&'static [NumberCheck]),
    Boolean,
    CoercedBoolean,
    Date,
    CoercedDate,
    Enum(&'static [&'static str]),
    Array { items: &'static Schema, min: usize },
    Object(&'static [Fields]),
    Union(&'static [Schema]),
    Optional(&'static Schema),
    Nullable(&'static Schema),
    Default(&'static Schema, DefaultValue),
}

#[derive(Clone, Debug)]
enum PathSegment {
    Key(&'static str),
    Index(usize),
}

#[derive(Clone, Debug)]
enum IssueKind {
    InvalidType { expected: &'static str, received: &'static str, note: Option<&'static str> },
    NotInteger,
    UnsafeInteger { positive: bool },
    InvalidValue(&'static [&'static str]),
    TooSmall { origin: &'static str, minimum: f64 },
    TooBig { origin: &'static str, maximum: f64 },
    Regex(&'static str),
    Url,
    Custom,
    Union(Vec<Vec<Issue>>),
}

#[derive(Clone, Debug)]
struct Issue {
    kind: IssueKind,
    reversed_path: Vec<PathSegment>,
}

struct Outcome {
    value: JsValue,
    issues: Vec<Issue>,
}

impl From<JsValue> for Outcome {
    fn from(value: JsValue) -> Self {
        Self { value, issues: Vec::new() }
    }
}

impl From<IssueKind> for Issue {
    fn from(kind: IssueKind) -> Self {
        Self { kind, reversed_path: Vec::new() }
    }
}

fn parsed_type(value: &JsValue) -> &'static str {
    match value {
        JsValue::Undefined => "undefined",
        JsValue::Null => "null",
        JsValue::Bool(_) => "boolean",
        JsValue::Number(number) if number.is_nan() => "NaN",
        JsValue::Number(_) => "number",
        JsValue::String(_) => "string",
        JsValue::Date(_) => "Date",
        JsValue::Array(_) => "array",
        JsValue::Object(_) => "object",
    }
}

fn non_finite(value: &JsValue) -> Option<&'static str> {
    match value {
        JsValue::Number(number) if number.is_nan() => Some("NaN"),
        JsValue::Number(f64::INFINITY) => Some("Infinity"),
        JsValue::Number(f64::NEG_INFINITY) => Some("-Infinity"),
        _ => None,
    }
}

impl Issue {
    fn wrong_type(expected: &'static str, value: &JsValue) -> Self {
        let note = non_finite(value).filter(|_| expected == "number");
        IssueKind::InvalidType { expected, received: parsed_type(value), note }.into()
    }

    fn within(mut self, segment: PathSegment) -> Self {
        self.reversed_path.push(segment);
        self
    }

    fn aborts(&self) -> bool {
        matches!(
            self.kind,
            IssueKind::InvalidType { .. } | IssueKind::NotInteger | IssueKind::InvalidValue(_) | IssueKind::Union(_)
        )
    }

    fn message(&self) -> String {
        match &self.kind {
            IssueKind::InvalidType { expected, received, .. } => {
                format!("Invalid input: expected {expected}, received {received}")
            }
            IssueKind::NotInteger => "Invalid input: expected int, received number".into(),
            IssueKind::UnsafeInteger { positive: true } => "Too big: expected int to be <=9007199254740991".into(),
            IssueKind::UnsafeInteger { positive: false } => "Too small: expected int to be >=-9007199254740991".into(),
            IssueKind::InvalidValue([value]) => format!("Invalid input: expected \"{value}\""),
            IssueKind::InvalidValue(values) => {
                format!("Invalid option: expected one of \"{}\"", values.join("\"|\""))
            }
            IssueKind::TooSmall { origin, minimum } => {
                let minimum = number_to_string(*minimum);
                match *origin {
                    "string" => format!("Too small: expected string to have >={minimum} characters"),
                    "array" => format!("Too small: expected array to have >={minimum} items"),
                    _ => format!("Too small: expected {origin} to be >={minimum}"),
                }
            }
            IssueKind::TooBig { origin, maximum } => {
                format!("Too big: expected {origin} to be <={}", number_to_string(*maximum))
            }
            IssueKind::Regex(source) => format!("Invalid string: must match pattern /{source}/"),
            IssueKind::Url => "Invalid URL".into(),
            IssueKind::Custom | IssueKind::Union(_) => "Invalid input".into(),
        }
    }

    fn details(&self) -> JsObject {
        const SAFE_NOTE: &str = "Integers must be within the safe integer range.";
        const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
        let object = JsObject::new();
        match &self.kind {
            IssueKind::InvalidType { expected, note, .. } => {
                let object = object.with("expected", *expected).with("code", "invalid_type");
                match note {
                    Some(note) => object.with("received", *note),
                    None => object,
                }
            }
            IssueKind::NotInteger => {
                object.with("expected", "int").with("format", "safeint").with("code", "invalid_type")
            }
            IssueKind::UnsafeInteger { positive } => {
                let (code, bound, limit) = if *positive {
                    ("too_big", "maximum", MAX_SAFE_INTEGER)
                } else {
                    ("too_small", "minimum", -MAX_SAFE_INTEGER)
                };
                object
                    .with("code", code)
                    .with(bound, limit)
                    .with("note", SAFE_NOTE)
                    .with("origin", "int")
                    .with("inclusive", true)
            }
            IssueKind::InvalidValue(values) => object.with("code", "invalid_value").with("values", values.to_vec()),
            IssueKind::TooSmall { origin, minimum } => object
                .with("origin", *origin)
                .with("code", "too_small")
                .with("minimum", *minimum)
                .with("inclusive", true),
            IssueKind::TooBig { origin, maximum } => {
                object.with("origin", *origin).with("code", "too_big").with("maximum", *maximum).with("inclusive", true)
            }
            IssueKind::Regex(source) => object
                .with("origin", "string")
                .with("code", "invalid_format")
                .with("format", "regex")
                .with("pattern", format!("/{source}/")),
            IssueKind::Url => object.with("code", "invalid_format").with("format", "url"),
            IssueKind::Custom => object.with("code", "custom"),
            IssueKind::Union(errors) => object
                .with("code", "invalid_union")
                .with("errors", errors.iter().map(|issues| issues_value(issues)).collect::<Vec<_>>()),
        }
    }

    fn to_js(&self) -> JsObject {
        let path: Vec<JsValue> = self
            .reversed_path
            .iter()
            .rev()
            .map(|segment| match segment {
                PathSegment::Key(key) => (*key).into(),
                PathSegment::Index(index) => JsValue::Number(*index as f64),
            })
            .collect();
        self.details().with("path", path).with("message", self.message())
    }
}

fn issues_value(issues: &[Issue]) -> JsValue {
    issues.iter().map(Issue::to_js).collect::<Vec<_>>().into()
}

fn zod_error(issues: &[Issue]) -> Error {
    let issues = issues_value(issues);
    let message = stringify_pretty(&issues).unwrap_or_default();
    Error::new("ZodError", message).with_field("issues", issues)
}

#[derive(Clone, Copy, PartialEq)]
enum Absence {
    Required,
    Optional,
    Defaulted,
}

impl Schema {
    pub(crate) fn parse(&self, value: &JsValue) -> Result<JsValue, Error> {
        let outcome = self.run(value);
        if outcome.issues.is_empty() { Ok(outcome.value) } else { Err(zod_error(&outcome.issues)) }
    }

    fn unwrapped(&self) -> &Self {
        match self {
            Self::Default(inner, _) | Self::Optional(inner) => inner,
            _ => self,
        }
    }

    pub(crate) fn accepts_boolean(&self) -> bool {
        let is_boolean = |schema: &Self| matches!(schema, Self::Boolean | Self::CoercedBoolean);
        match self.unwrapped() {
            Self::Union(options) => options.iter().any(is_boolean),
            schema => is_boolean(schema),
        }
    }

    pub(crate) fn is_list(&self) -> bool {
        matches!(self.unwrapped(), Self::Array { .. })
    }

    fn absence(&self) -> Absence {
        match self {
            Self::Default(..) => Absence::Defaulted,
            Self::Optional(inner) if inner.absence() == Absence::Defaulted => Absence::Defaulted,
            Self::Optional(_) => Absence::Optional,
            Self::Nullable(inner) => inner.absence(),
            _ => Absence::Required,
        }
    }

    fn run(&self, value: &JsValue) -> Outcome {
        match (self, value) {
            (Self::String(checks), JsValue::String(text)) => check_string(checks, text),
            (Self::String(_), _) => fail(Issue::wrong_type("string", value)),
            (Self::CoercedString, _) => JsValue::String(coerce_string(value)).into(),
            (Self::Number(checks), JsValue::Number(number)) if number.is_finite() => check_number(checks, *number),
            (Self::Number(_), _) => fail(Issue::wrong_type("number", value)),
            (Self::Url, JsValue::String(text)) => check_url(text),
            (Self::Url, _) => fail(Issue::wrong_type("string", value)),
            (Self::CoercedNumber(checks), JsValue::String(text)) => {
                Self::Number(checks).run(&js::to_number(text).into())
            }
            (Self::CoercedNumber(checks), _) => Self::Number(checks).run(value),
            (Self::Boolean, JsValue::Bool(_)) | (Self::Date, JsValue::Date(_)) => value.clone().into(),
            (Self::Boolean, _) => fail(Issue::wrong_type("boolean", value)),
            (Self::CoercedBoolean, _) => JsValue::Bool(is_truthy(value)).into(),
            (Self::Date, _) => fail(Issue::wrong_type("date", value)),
            (Self::CoercedDate, _) => match coerce_date(value) {
                Some(date) => JsValue::Date(date).into(),
                None => fail(
                    IssueKind::InvalidType { expected: "date", received: "Date", note: Some("Invalid Date") }.into(),
                ),
            },
            (Self::Enum(values), JsValue::String(text)) if values.contains(&text.as_str()) => value.clone().into(),
            (Self::Enum(values), _) => fail(IssueKind::InvalidValue(values).into()),
            (Self::Array { items, min }, JsValue::Array(entries)) => run_array(items, *min, entries),
            (Self::Array { .. }, _) => fail(Issue::wrong_type("array", value)),
            (Self::Object(shape), JsValue::Object(input)) => run_object(shape, input),
            (Self::Object(_), _) => fail(Issue::wrong_type("object", value)),
            (Self::Union(options), _) => run_union(options, value),
            (Self::Optional(inner), JsValue::Undefined) if inner.absence() != Absence::Defaulted => {
                JsValue::Undefined.into()
            }
            (Self::Nullable(_), JsValue::Null) => JsValue::Null.into(),
            (Self::Default(_, default), JsValue::Undefined) => default.value().into(),
            (Self::Optional(inner) | Self::Nullable(inner) | Self::Default(inner, _), _) => inner.run(value),
        }
    }
}

impl DefaultValue {
    fn value(self) -> JsValue {
        match self {
            Self::False => JsValue::Bool(false),
            Self::EmptyArray => JsValue::Array(vec![].into()),
            Self::Text(text) => text.into(),
            Self::Number(number) => number.into(),
        }
    }
}

fn fail(issue: Issue) -> Outcome {
    Outcome { value: JsValue::Undefined, issues: vec![issue] }
}

fn check_string(checks: &[StringCheck], text: &str) -> Outcome {
    let mut issues: Vec<Issue> = Vec::new();
    for check in checks {
        match check {
            StringCheck::MinLength(minimum) if js::utf16_len(text) < *minimum => {
                issues.push(IssueKind::TooSmall { origin: "string", minimum: *minimum as f64 }.into());
            }
            StringCheck::Regex(source, matches) if !matches(text) => issues.push(IssueKind::Regex(source).into()),
            StringCheck::Refine(accepts) if issues.is_empty() && !accepts(text) => {
                issues.push(IssueKind::Custom.into());
            }
            _ => {}
        }
    }
    Outcome { value: text.into(), issues }
}

fn check_url(text: &str) -> Outcome {
    let trimmed = js::trim(text);
    let is_url = js_compat::urls::JsUrl::can_parse(trimmed);
    if is_url { JsValue::from(trimmed).into() } else { fail(IssueKind::Url.into()) }
}

fn check_number(checks: &[NumberCheck], number: f64) -> Outcome {
    const SAFE_LIMIT: f64 = 9_007_199_254_740_991.0;
    let is_integer = number.fract() == 0.0;
    let mut issues: Vec<Issue> = Vec::new();
    for check in checks {
        match check {
            NumberCheck::Int if !is_integer => {
                issues.push(IssueKind::NotInteger.into());
                break;
            }
            NumberCheck::Int if number.abs() > SAFE_LIMIT => {
                issues.push(IssueKind::UnsafeInteger { positive: number > 0.0 }.into());
            }
            NumberCheck::Min(minimum) if number < *minimum => {
                issues.push(IssueKind::TooSmall { origin: "number", minimum: *minimum }.into());
            }
            NumberCheck::Max(maximum) if number > *maximum => {
                issues.push(IssueKind::TooBig { origin: "number", maximum: *maximum }.into());
            }
            NumberCheck::RefineInteger if !is_integer => issues.push(IssueKind::Custom.into()),
            _ => {}
        }
    }
    Outcome { value: number.into(), issues }
}

fn run_array(schema: &Schema, min: usize, entries: &[JsValue]) -> Outcome {
    let mut values = Vec::with_capacity(entries.len());
    let mut issues = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        let outcome = schema.run(entry);
        issues.extend(outcome.issues.into_iter().map(|issue| issue.within(PathSegment::Index(index))));
        values.push(outcome.value);
    }
    if entries.len() < min {
        issues.push(IssueKind::TooSmall { origin: "array", minimum: min as f64 }.into());
    }
    Outcome { value: values.into(), issues }
}

fn run_object(shape: &[Fields], input: &JsObject) -> Outcome {
    let mut object = JsObject::new();
    let mut issues = Vec::new();
    for (key, schema) in shape.iter().copied().flatten() {
        let entry = input.get(key);
        let absence = schema.absence();
        if entry.is_none() && absence == Absence::Optional {
            continue;
        }
        let outcome = schema.run(entry.unwrap_or(&JsValue::Undefined));
        issues.extend(outcome.issues.into_iter().map(|issue| issue.within(PathSegment::Key(key))));
        if entry.is_some() || !outcome.value.is_undefined() {
            object.insert(*key, outcome.value);
        }
    }
    Outcome { value: object.into(), issues }
}

fn run_union(options: &[Schema], value: &JsValue) -> Outcome {
    let mut outcomes = Vec::with_capacity(options.len());
    for option in options {
        let outcome = option.run(value);
        if outcome.issues.is_empty() {
            return outcome;
        }
        outcomes.push(outcome);
    }
    let mut recoverable = outcomes.iter().enumerate().filter(|(_, outcome)| !outcome.issues.iter().any(Issue::aborts));
    if let (Some((index, _)), None) = (recoverable.next(), recoverable.next()) {
        return outcomes.swap_remove(index);
    }
    fail(IssueKind::Union(outcomes.into_iter().map(|outcome| outcome.issues).collect()).into())
}

fn is_truthy(value: &JsValue) -> bool {
    match value {
        JsValue::Undefined | JsValue::Null => false,
        JsValue::Bool(value) => *value,
        JsValue::Number(number) => *number != 0.0 && !number.is_nan(),
        JsValue::String(text) => !text.is_empty(),
        JsValue::Date(_) | JsValue::Array(_) | JsValue::Object(_) => true,
    }
}

fn coerce_string(value: &JsValue) -> String {
    match value {
        JsValue::String(text) => text.clone(),
        JsValue::Undefined => "undefined".into(),
        JsValue::Number(number) => number_to_string(*number),
        JsValue::Object(_) => "[object Object]".into(),
        JsValue::Array(items) => items.iter().map(joined_item).collect::<Vec<_>>().join(","),
        JsValue::Date(date) => date_text(*date),
        JsValue::Null | JsValue::Bool(_) => stringify(value).unwrap_or_default(),
    }
}

fn date_text(date: JsDate) -> String {
    let utc = date.to_utc_string();
    let mut parts = utc.split([',', ' ']).filter(|part| !part.is_empty());
    let mut next = || parts.next().unwrap_or_default();
    let [weekday, day, month, year, time] = std::array::from_fn(|_| next());
    format!("{weekday} {month} {day} {year} {time} GMT+0000 (Coordinated Universal Time)")
}

fn joined_item(item: &JsValue) -> String {
    if item.is_nullish() { String::new() } else { deeper(|| coerce_string(item)) }
}

fn coerce_date(value: &JsValue) -> Option<JsDate> {
    match value {
        JsValue::Date(date) => Some(*date),
        JsValue::Null => Some(JsDate(0)),
        JsValue::Bool(value) => Some(JsDate(i64::from(*value))),
        JsValue::Number(number) => JsDate::from_f64(*number),
        JsValue::Undefined => None,
        text => parse_date(&coerce_string(text), &Zone::utc()),
    }
}
