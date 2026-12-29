use js_compat::{JsObject, JsValue};

use super::issue::{Flow, Issue, ZodError};
use super::{Kind, Schema};
use crate::js;

#[derive(Clone, Copy)]
struct Mode {
    backward: bool,
    skip_checks: bool,
}

#[derive(Default)]
struct Payload {
    value: JsValue,
    issues: Vec<Issue>,
    aborted: bool,
    fallback: bool,
}

struct Unidirectional;

type Run = Result<Payload, Unidirectional>;

impl From<JsValue> for Payload {
    fn from(value: JsValue) -> Self {
        Self { value, ..Self::default() }
    }
}

impl Payload {
    fn aborted_since(&self, start: usize) -> bool {
        self.aborted || self.issues[start..].iter().any(|issue| issue.flow != Flow::Continue)
    }

    fn explicitly_aborted(&self) -> bool {
        self.aborted || self.issues.iter().any(|issue| issue.flow == Flow::Abort)
    }

    fn absorb(&mut self, segment: impl Into<JsValue>, issues: Vec<Issue>) {
        if issues.is_empty() {
            return;
        }
        let segment = segment.into();
        self.issues.extend(issues.into_iter().map(|mut issue| {
            issue.prefix(segment.clone());
            issue
        }));
    }
}

fn same_value(left: &JsValue, right: &JsValue) -> bool {
    match (left, right) {
        (JsValue::Number(left), JsValue::Number(right)) => left == right || left.is_nan() && right.is_nan(),
        (JsValue::Date(_) | JsValue::Array(_) | JsValue::Object(_), _) => false,
        _ => left == right,
    }
}

impl Schema {
    pub fn parse(&self, value: JsValue) -> Result<JsValue, ZodError> {
        self.start(value, Mode { backward: false, skip_checks: false })
    }

    pub fn encode(&self, value: JsValue) -> Result<JsValue, ZodError> {
        self.start(value, Mode { backward: true, skip_checks: false })
    }

    fn start(&self, value: JsValue, mode: Mode) -> Result<JsValue, ZodError> {
        let payload = self.run(value.into(), mode).map_err(|Unidirectional| ZodError::Unidirectional)?;
        if payload.issues.is_empty() { Ok(payload.value) } else { Err(ZodError::new(payload.issues)) }
    }

    fn run(&self, payload: Payload, mode: Mode) -> Run {
        if self.0.checks.is_empty() || mode.skip_checks {
            return self.parse_kind(payload, mode);
        }
        if !mode.backward {
            return Ok(self.run_checks(self.parse_kind(payload, mode)?));
        }
        let mut canary = self.parse_kind(payload.value.clone().into(), Mode { skip_checks: true, ..mode })?;
        if canary.aborted_since(0) {
            canary.aborted = true;
            return Ok(canary);
        }
        self.parse_kind(self.run_checks(payload), mode)
    }

    fn run_checks(&self, mut payload: Payload) -> Payload {
        let mut aborted = payload.aborted_since(0);
        for check in &self.0.checks {
            let skip = if check.measures_length() { payload.explicitly_aborted() } else { aborted };
            if skip {
                continue;
            }
            let seen = payload.issues.len();
            check.apply(&mut payload.value, &mut payload.issues);
            aborted = aborted || payload.issues.len() > seen && payload.aborted_since(seen);
        }
        payload
    }

    fn mismatch(&self, mut payload: Payload, expected: &str) -> Payload {
        payload.issues.push(Issue::invalid_type(expected, &payload.value, self.0.message.as_ref()));
        payload
    }

    fn raise(&self, mut payload: Payload, fields: JsObject) -> Payload {
        payload.issues.push(Issue::new(fields, &payload.value, self.0.message.as_ref(), Flow::Unset));
        payload
    }

    fn parse_kind(&self, mut payload: Payload, mode: Mode) -> Run {
        Ok(match &self.0.kind {
            Kind::String { coerce } => {
                if *coerce && payload.value.as_str().is_none() {
                    payload.value = js::to_text(&payload.value).into();
                }
                match payload.value {
                    JsValue::String(_) => payload,
                    _ => self.mismatch(payload, "string"),
                }
            }
            Kind::Number { coerce } => {
                if *coerce {
                    payload.value = js::to_number(&payload.value).into();
                }
                self.parse_number(payload)
            }
            Kind::Boolean { coerce } => {
                if *coerce {
                    payload.value = js::to_boolean(&payload.value).into();
                }
                match payload.value {
                    JsValue::Bool(_) => payload,
                    _ => self.mismatch(payload, "boolean"),
                }
            }
            Kind::Date => match payload.value {
                JsValue::Date(_) => payload,
                _ => self.mismatch(payload, "date"),
            },
            Kind::Null => match payload.value {
                JsValue::Null => payload,
                _ => self.mismatch(payload, "null"),
            },
            Kind::Unknown | Kind::Any => payload,
            Kind::Never => self.mismatch(payload, "never"),
            Kind::Enum(values) | Kind::Literal(values) => {
                if values.iter().any(|value| same_value(value, &payload.value)) {
                    payload
                } else {
                    let fields = JsObject::new().with("code", "invalid_value").with("values", values.clone());
                    self.raise(payload, fields)
                }
            }
            Kind::Array(element) => self.parse_array(payload, element, mode)?,
            Kind::Object { shape, catchall } => self.parse_object(payload, shape, catchall.as_ref(), mode)?,
            Kind::Record { key, value } => self.parse_record(payload, key, value, mode)?,
            Kind::Union { options, .. } => self.parse_union(payload, options, mode)?,
            Kind::Discriminated { key, options, cases } => {
                if !matches!(payload.value, JsValue::Object(_) | JsValue::Date(_)) {
                    let fields = JsObject::new().with("code", "invalid_type").with("expected", "object");
                    return Ok(self.raise(payload, fields));
                }
                let found = payload.value.get(key).cloned().unwrap_or_default();
                if let Some((_, option)) = cases.iter().find(|(value, _)| same_value(value, &found)) {
                    return options[*option].run(payload, mode);
                }
                if mode.backward {
                    return self.parse_union(payload, options, mode);
                }
                let names: Vec<JsValue> = cases.iter().map(|(value, _)| value.clone()).collect();
                let fields = JsObject::new()
                    .with("code", "invalid_union")
                    .with("errors", Vec::<JsValue>::new())
                    .with("note", "No matching discriminator")
                    .with("discriminator", &**key)
                    .with("options", names);
                let issue = Issue::new(fields, &payload.value, self.0.message.as_ref(), Flow::Unset);
                payload.issues.push(issue.at([JsValue::from(&**key)]));
                payload
            }
            Kind::Optional(inner) => {
                let absent = payload.value.is_undefined();
                if inner.accepts_absence() {
                    let result = inner.run(payload, mode)?;
                    if absent && (!result.issues.is_empty() || result.fallback) {
                        return Ok(Payload::default());
                    }
                    return Ok(result);
                }
                if absent { payload } else { inner.run(payload, mode)? }
            }
            Kind::Nullable(inner) => match payload.value {
                JsValue::Null => payload,
                _ => inner.run(payload, mode)?,
            },
            Kind::Default { inner, value } => {
                if mode.backward {
                    return inner.run(payload, mode);
                }
                if payload.value.is_undefined() {
                    payload.value = value.clone();
                    return Ok(payload);
                }
                let mut result = inner.run(payload, mode)?;
                if result.value.is_undefined() {
                    result.value = value.clone();
                }
                result
            }
            Kind::Prefault { inner, value } => {
                if !mode.backward && payload.value.is_undefined() {
                    payload.value = value.clone();
                }
                inner.run(payload, mode)?
            }
            Kind::NonOptional(inner) => {
                let result = inner.run(payload, mode)?;
                if result.issues.is_empty() && result.value.is_undefined() {
                    let fields = JsObject::new().with("code", "invalid_type").with("expected", "nonoptional");
                    return Ok(self.raise(result, fields));
                }
                result
            }
            Kind::Readonly(inner) => inner.run(payload, mode)?,
            Kind::Transform(change) => {
                if mode.backward {
                    return Err(Unidirectional);
                }
                Payload { value: change(payload.value), fallback: true, ..payload }
            }
            Kind::Pipe { input, output } => {
                let (first, second) = if mode.backward { (output, input) } else { (input, output) };
                let mut left = first.run(payload, mode)?;
                if !left.issues.is_empty() {
                    left.aborted = true;
                    return Ok(left);
                }
                second.run(Payload { value: left.value, fallback: left.fallback, ..Payload::default() }, mode)?
            }
            Kind::Codec { input, output, decode, encode } => {
                let (first, change, second) =
                    if mode.backward { (output, encode, input) } else { (input, decode, output) };
                let mut left = first.run(payload, mode)?;
                if !left.issues.is_empty() {
                    left.aborted = true;
                    return Ok(left);
                }
                match change(left.value) {
                    Ok(value) => second.run(value.into(), mode)?,
                    Err(rejection) => {
                        let (value, fields) = *rejection;
                        let issue = Issue::new(fields, &value, self.0.message.as_ref(), Flow::Abort);
                        Payload { value, issues: vec![issue], aborted: true, fallback: left.fallback }
                    }
                }
            }
        })
    }

    fn parse_number(&self, mut payload: Payload) -> Payload {
        let received = match payload.value {
            JsValue::Number(number) if number.is_finite() => return payload,
            JsValue::Number(number) if number.is_nan() => Some("NaN"),
            JsValue::Number(_) => Some("Infinity"),
            _ => None,
        };
        let mut issue = Issue::invalid_type("number", &payload.value, self.0.message.as_ref());
        if let Some(received) = received {
            issue.fields.insert("received", received);
        }
        payload.issues.push(issue);
        payload
    }

    fn parse_array(&self, mut payload: Payload, element: &Schema, mode: Mode) -> Run {
        let JsValue::Array(values) = payload.value else { return Ok(self.mismatch(payload, "array")) };
        let mut parsed = Vec::with_capacity(values.len());
        payload.value = JsValue::Undefined;
        for (index, value) in values.into_iter().enumerate() {
            let result = element.run(value.into(), mode)?;
            payload.absorb(index as f64, result.issues);
            parsed.push(result.value);
        }
        payload.value = JsValue::Array(parsed.into());
        Ok(payload)
    }

    fn parse_object(
        &self,
        mut payload: Payload,
        shape: &[(Box<str>, Schema)],
        catchall: Option<&Schema>,
        mode: Mode,
    ) -> Run {
        let mut input = match payload.value {
            JsValue::Object(object) => object,
            JsValue::Date(_) => JsObject::new(),
            _ => return Ok(self.mismatch(payload, "object")),
        };
        let mut output = JsObject::new();
        payload.value = JsValue::Undefined;
        for (key, schema) in shape {
            let found = input.get_mut(key).map(std::mem::take);
            let present = found.is_some();
            let result = schema.run(found.unwrap_or_default().into(), mode)?;
            write_property(&mut payload, &mut output, key, result, present, schema);
        }
        if let Some(catchall) = catchall {
            self.parse_rest(&mut payload, &mut output, input, shape, catchall, mode)?;
        }
        payload.value = output.into();
        Ok(payload)
    }

    fn parse_rest(
        &self,
        payload: &mut Payload,
        output: &mut JsObject,
        input: JsObject,
        shape: &[(Box<str>, Schema)],
        catchall: &Schema,
        mode: Mode,
    ) -> Result<(), Unidirectional> {
        let extra = input.iter().filter(|(key, _)| *key != "__proto__" && !shape.iter().any(|(own, _)| &**own == *key));
        if matches!(catchall.0.kind, Kind::Never) {
            let keys: Vec<&str> = extra.map(|(key, _)| key).collect();
            if !keys.is_empty() {
                let fields = JsObject::new().with("code", "unrecognized_keys").with("keys", keys);
                payload.issues.push(Issue::new(fields, &JsValue::Undefined, self.0.message.as_ref(), Flow::Unset));
            }
            return Ok(());
        }
        for (key, value) in extra {
            let result = catchall.run(value.clone().into(), mode)?;
            write_property(payload, output, key, result, true, catchall);
        }
        Ok(())
    }

    fn parse_record(&self, mut payload: Payload, key_schema: &Schema, schema: &Schema, mode: Mode) -> Run {
        let JsValue::Object(input) = payload.value else { return Ok(self.mismatch(payload, "record")) };
        let mut output = JsObject::new();
        payload.value = JsValue::Undefined;
        if let Some(keys) = key_schema.values() {
            self.parse_known_keys(&mut payload, &mut output, &input, &keys, (key_schema, schema), mode)?;
        } else {
            for (key, value) in input.iter().filter(|(key, _)| *key != "__proto__") {
                let mut name = key_schema.run(JsValue::from(key).into(), mode)?;
                if !name.issues.is_empty() && is_numeric(key) {
                    let retried = key_schema.run(JsValue::from(js::to_number(&key.into())).into(), mode)?;
                    if retried.issues.is_empty() {
                        name = retried;
                    }
                }
                if name.issues.is_empty() {
                    let result = schema.run(value.clone().into(), mode)?;
                    payload.absorb(key, result.issues);
                    output.insert(js::to_text(&name.value), result.value);
                } else {
                    payload.issues.push(self.invalid_key(key.into(), name.issues));
                }
            }
        }
        payload.value = output.into();
        Ok(payload)
    }

    fn parse_known_keys(
        &self,
        payload: &mut Payload,
        output: &mut JsObject,
        input: &JsObject,
        keys: &[JsValue],
        (key_schema, schema): (&Schema, &Schema),
        mode: Mode,
    ) -> Result<(), Unidirectional> {
        let mut known = Vec::with_capacity(keys.len());
        for key in keys.iter().filter(|key| matches!(key, JsValue::String(_) | JsValue::Number(_))) {
            let name = js::to_text(key);
            let result = key_schema.run(key.clone().into(), mode)?;
            if result.issues.is_empty() {
                let found = input.get(&name).cloned().unwrap_or_default();
                let parsed = schema.run(found.into(), mode)?;
                payload.absorb(key.clone(), parsed.issues);
                output.insert(js::to_text(&result.value), parsed.value);
            } else {
                payload.issues.push(self.invalid_key(key.clone(), result.issues));
            }
            known.push(name);
        }
        let extra: Vec<&str> =
            input.iter().map(|(key, _)| key).filter(|key| !known.iter().any(|name| name == key)).collect();
        if !extra.is_empty() {
            let fields = JsObject::new().with("code", "unrecognized_keys").with("keys", extra);
            payload.issues.push(Issue::new(fields, &JsValue::Undefined, self.0.message.as_ref(), Flow::Unset));
        }
        Ok(())
    }

    fn invalid_key(&self, key: JsValue, issues: Vec<Issue>) -> Issue {
        let issues: Vec<JsValue> = issues.into_iter().map(Issue::finish).collect();
        let fields = JsObject::new().with("code", "invalid_key").with("origin", "record").with("issues", issues);
        Issue::new(fields, &key, self.0.message.as_ref(), Flow::Unset).at([key])
    }

    fn parse_union(&self, payload: Payload, options: &[Schema], mode: Mode) -> Run {
        if let [only] = options {
            return only.run(payload, mode);
        }
        let mut results = Vec::with_capacity(options.len());
        for option in options {
            let result = option.run(payload.value.clone().into(), mode)?;
            if result.issues.is_empty() {
                return Ok(result);
            }
            results.push(result);
        }
        let mut survivors = results.iter().enumerate().filter(|(_, result)| !result.aborted_since(0));
        if let (Some((survivor, _)), None) = (survivors.next(), survivors.next()) {
            return Ok(results.swap_remove(survivor));
        }
        let errors: Vec<JsValue> = results
            .into_iter()
            .map(|result| result.issues.into_iter().map(Issue::finish).collect::<Vec<_>>().into())
            .collect();
        Ok(self.raise(payload, JsObject::new().with("code", "invalid_union").with("errors", errors)))
    }
}

fn write_property(
    payload: &mut Payload,
    output: &mut JsObject,
    key: &str,
    result: Payload,
    present: bool,
    schema: &Schema,
) {
    let accepts_absence = schema.accepts_absence();
    let failed = !result.issues.is_empty();
    if present || !accepts_absence || !schema.yields_absence() {
        payload.absorb(key, result.issues);
    }
    if !present && !accepts_absence {
        if !failed {
            let fields = JsObject::new().with("code", "invalid_type").with("expected", "nonoptional");
            let issue = Issue::new(fields, &JsValue::Undefined, None, Flow::Unset);
            payload.issues.push(issue.at([JsValue::from(key)]));
        }
        return;
    }
    if present || !result.value.is_undefined() {
        output.insert(key, result.value);
    }
}

fn is_numeric(key: &str) -> bool {
    let digits = key.strip_prefix('-').unwrap_or(key);
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, "0"));
    let numeric = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    numeric(whole) && numeric(fraction)
}
