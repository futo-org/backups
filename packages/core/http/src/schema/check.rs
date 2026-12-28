use std::sync::Arc;

use js_compat::urls::JsUrl;
use js_compat::{JsObject, JsValue, utf16};

use super::issue::{Flow, Issue};
use super::pattern::Pattern;
use super::patterns;
use crate::js;

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const SAFE_RANGE_NOTE: &str = "Integers must be within the safe integer range.";

pub(super) type Overwrite = Arc<dyn Fn(JsValue) -> JsValue + Send + Sync>;
pub(super) type Test = Arc<dyn Fn(&JsValue) -> bool + Send + Sync>;
pub(super) type Examine = Arc<dyn Fn(&JsValue, &mut Refinement) + Send + Sync>;

#[derive(Clone)]
pub(super) enum CheckKind {
    MinLength(f64),
    MaxLength(f64),
    Length(f64),
    Less { limit: f64, inclusive: bool },
    Greater { limit: f64, inclusive: bool },
    MultipleOf(f64),
    SafeInteger,
    Format { name: &'static str, pattern: Arc<Pattern>, matcher: Option<fn(&str) -> bool> },
    Url { http_only: bool },
    Includes(Arc<str>, Arc<Pattern>),
    StartsWith(Arc<str>, Arc<Pattern>),
    EndsWith(Arc<str>, Arc<Pattern>),
    Overwrite(Overwrite),
    Refine { test: Test, path: Vec<JsValue> },
    Examine(Examine),
}

#[derive(Clone)]
pub(super) struct Check {
    pub kind: CheckKind,
    pub message: Option<Arc<str>>,
    pub abort: bool,
}

#[derive(Default)]
pub struct Refinement {
    issues: Vec<Issue>,
}

impl Refinement {
    pub fn add_issue(&mut self, message: &str, path: impl IntoIterator<Item = JsValue>) {
        let path: Vec<JsValue> = path.into_iter().collect();
        let mut fields = JsObject::new().with("code", "custom");
        if !path.is_empty() {
            fields.insert("path", JsValue::Undefined);
        }
        fields.insert("message", message);
        self.issues.push(Issue::new(fields, &JsValue::Undefined, None, Flow::Continue).at(path));
    }

    pub fn add_raw_issue(&mut self, mut fields: JsObject) {
        if fields.get("code").is_none_or(JsValue::is_nullish) {
            fields.insert("code", "custom");
        }
        let path = match fields.get("path") {
            Some(JsValue::Array(path)) => Some(path.clone()),
            _ => None,
        };
        let issue = Issue::new(fields, &JsValue::Undefined, None, Flow::Continue);
        self.issues.push(match path {
            Some(path) => issue.at(path),
            None => issue,
        });
    }
}

#[derive(Default, Clone)]
pub(super) struct Bag {
    pub minimum: Option<f64>,
    pub maximum: Option<f64>,
    pub exclusive_minimum: Option<f64>,
    pub exclusive_maximum: Option<f64>,
    pub multiple_of: Option<f64>,
    pub format: Option<&'static str>,
    pub patterns: Vec<Arc<Pattern>>,
}

fn tighten(current: &mut Option<f64>, limit: f64, tighter: fn(&f64, &f64) -> bool, open: f64) {
    if tighter(&limit, &current.unwrap_or(open)) {
        *current = Some(limit);
    }
}

impl Bag {
    fn add_pattern(&mut self, pattern: &Arc<Pattern>) {
        if !self.patterns.iter().any(|known| Arc::ptr_eq(known, pattern)) {
            self.patterns.push(pattern.clone());
        }
    }

    pub fn attach(&mut self, check: &Check) {
        match &check.kind {
            CheckKind::MinLength(limit) | CheckKind::Greater { limit, inclusive: true } => {
                tighten(&mut self.minimum, *limit, f64::gt, f64::NEG_INFINITY);
            }
            CheckKind::MaxLength(limit) | CheckKind::Less { limit, inclusive: true } => {
                tighten(&mut self.maximum, *limit, f64::lt, f64::INFINITY);
            }
            CheckKind::Greater { limit, .. } => {
                tighten(&mut self.exclusive_minimum, *limit, f64::gt, f64::NEG_INFINITY);
            }
            CheckKind::Less { limit, .. } => tighten(&mut self.exclusive_maximum, *limit, f64::lt, f64::INFINITY),
            CheckKind::Length(length) => {
                self.minimum = Some(*length);
                self.maximum = Some(*length);
            }
            CheckKind::MultipleOf(divisor) => {
                self.multiple_of.get_or_insert(*divisor);
            }
            CheckKind::SafeInteger => {
                self.format = Some("safeint");
                self.minimum = Some(-MAX_SAFE_INTEGER);
                self.maximum = Some(MAX_SAFE_INTEGER);
            }
            CheckKind::Format { name, pattern, .. } => {
                self.format = Some(name);
                self.add_pattern(pattern);
            }
            CheckKind::Url { .. } => self.format = Some("url"),
            CheckKind::Includes(_, pattern) | CheckKind::StartsWith(_, pattern) | CheckKind::EndsWith(_, pattern) => {
                self.add_pattern(pattern);
            }
            CheckKind::Overwrite(_) | CheckKind::Refine { .. } | CheckKind::Examine(_) => {}
        }
    }
}

fn length_of(value: &JsValue) -> Option<(f64, &'static str)> {
    match value {
        JsValue::String(text) => Some((utf16::len(text) as f64, "string")),
        JsValue::Array(values) => Some((values.len() as f64, "array")),
        JsValue::Object(object) => {
            let length = object.get("length").filter(|length| !length.is_undefined())?;
            Some((js::to_number(length), "unknown"))
        }
        _ => None,
    }
}

fn text(value: &JsValue) -> &str {
    value.as_str().unwrap_or_default()
}

impl Check {
    pub fn new(kind: CheckKind) -> Self {
        Self { kind, message: None, abort: false }
    }

    pub fn measures_length(&self) -> bool {
        matches!(self.kind, CheckKind::MinLength(_) | CheckKind::MaxLength(_) | CheckKind::Length(_))
    }

    fn flow(&self) -> Flow {
        if self.abort { Flow::Abort } else { Flow::Continue }
    }

    fn raise(&self, issues: &mut Vec<Issue>, input: &JsValue, fields: JsObject) {
        issues.push(Issue::new(fields, input, self.message.as_ref(), self.flow()));
    }

    pub fn apply(&self, value: &mut JsValue, issues: &mut Vec<Issue>) {
        match &self.kind {
            CheckKind::MinLength(limit) => self.check_length(value, issues, *limit, |length, limit| length >= limit),
            CheckKind::MaxLength(limit) => self.check_length(value, issues, *limit, |length, limit| length <= limit),
            CheckKind::Length(limit) => self.check_length(value, issues, *limit, |length, limit| length == limit),
            CheckKind::Less { limit, inclusive } => {
                let number = js::to_number(value);
                if !(number < *limit || *inclusive && number == *limit) {
                    self.raise(issues, value, number_bound("too_big", "maximum", *limit, *inclusive));
                }
            }
            CheckKind::Greater { limit, inclusive } => {
                let number = js::to_number(value);
                if !(number > *limit || *inclusive && number == *limit) {
                    self.raise(issues, value, number_bound("too_small", "minimum", *limit, *inclusive));
                }
            }
            CheckKind::MultipleOf(divisor) => {
                if js::float_safe_remainder(js::to_number(value), *divisor) != 0.0 {
                    let fields = JsObject::new()
                        .with("origin", "number")
                        .with("code", "not_multiple_of")
                        .with("divisor", *divisor);
                    self.raise(issues, value, fields);
                }
            }
            CheckKind::SafeInteger => self.check_integer(value, issues),
            CheckKind::Format { name, pattern, matcher } => {
                let text = text(value);
                if !matcher.map_or_else(|| pattern.test(text), |matches| matches(text)) {
                    self.raise(issues, value, format_fields(name).with("pattern", pattern.to_string()));
                }
            }
            CheckKind::Url { http_only } => self.check_url(value, issues, *http_only),
            CheckKind::Includes(part, _) => {
                if !text(value).contains(&**part) {
                    self.raise(issues, value, format_fields("includes").with("includes", &**part));
                }
            }
            CheckKind::StartsWith(prefix, _) => {
                if !text(value).starts_with(&**prefix) {
                    self.raise(issues, value, format_fields("starts_with").with("prefix", &**prefix));
                }
            }
            CheckKind::EndsWith(suffix, _) => {
                if !text(value).ends_with(&**suffix) {
                    self.raise(issues, value, format_fields("ends_with").with("suffix", &**suffix));
                }
            }
            CheckKind::Overwrite(change) => *value = change(std::mem::take(value)),
            CheckKind::Refine { test, path } => {
                if !test(value) {
                    let issue =
                        Issue::new(JsObject::new().with("code", "custom"), value, self.message.as_ref(), self.flow());
                    issues.push(issue.at(path.iter().cloned()));
                }
            }
            CheckKind::Examine(examine) => {
                let mut refinement = Refinement::default();
                examine(value, &mut refinement);
                issues.append(&mut refinement.issues);
            }
        }
    }

    fn check_length(&self, value: &JsValue, issues: &mut Vec<Issue>, limit: f64, accepts: fn(f64, f64) -> bool) {
        let Some((length, origin)) = length_of(value) else { return };
        if accepts(length, limit) {
            return;
        }
        let exact = matches!(self.kind, CheckKind::Length(_));
        let too_big = matches!(self.kind, CheckKind::MaxLength(_)) || exact && length > limit;
        let (code, bound) = if too_big { ("too_big", "maximum") } else { ("too_small", "minimum") };
        let mut fields =
            JsObject::new().with("origin", origin).with("code", code).with(bound, limit).with("inclusive", true);
        if exact {
            fields.insert("exact", true);
        }
        self.raise(issues, value, fields);
    }

    fn check_integer(&self, value: &JsValue, issues: &mut Vec<Issue>) {
        let number = value.as_f64().unwrap_or(f64::NAN);
        if !number.is_finite() || number.fract() != 0.0 {
            let fields = JsObject::new().with("expected", "int").with("format", "safeint").with("code", "invalid_type");
            issues.push(Issue::new(fields, value, self.message.as_ref(), Flow::Abort));
        } else if number.abs() > MAX_SAFE_INTEGER {
            let (code, bound, limit) = if number > 0.0 {
                ("too_big", "maximum", MAX_SAFE_INTEGER)
            } else {
                ("too_small", "minimum", -MAX_SAFE_INTEGER)
            };
            let fields = JsObject::new()
                .with("code", code)
                .with(bound, limit)
                .with("note", SAFE_RANGE_NOTE)
                .with("origin", "int")
                .with("inclusive", true);
            self.raise(issues, value, fields);
        }
    }

    fn check_url(&self, value: &mut JsValue, issues: &mut Vec<Issue>, http_only: bool) {
        let trimmed = js_compat::trim(text(value));
        let fields = || JsObject::new().with("code", "invalid_format").with("format", "url");
        if http_only && !patterns::starts_like_http(trimmed) {
            return self.raise(issues, value, fields().with("note", "Invalid URL format"));
        }
        let Ok(url) = JsUrl::parse(trimmed) else {
            return self.raise(issues, value, fields());
        };
        if http_only {
            if !patterns::is_domain(url.hostname()) {
                let fields = fields().with("note", "Invalid hostname").with("pattern", patterns::DOMAIN);
                self.raise(issues, value, fields);
            }
            if !matches!(url.protocol(), "http:" | "https:") {
                let fields = fields().with("note", "Invalid protocol").with("pattern", patterns::HTTP_PROTOCOL);
                self.raise(issues, value, fields);
            }
        }
        if trimmed.len() != text(value).len() {
            *value = trimmed.into();
        }
    }
}

fn format_fields(format: &str) -> JsObject {
    JsObject::new().with("origin", "string").with("code", "invalid_format").with("format", format)
}

fn number_bound(code: &str, bound: &str, limit: f64, inclusive: bool) -> JsObject {
    JsObject::new().with("origin", "number").with("code", code).with(bound, limit).with("inclusive", inclusive)
}
