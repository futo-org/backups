use std::collections::HashMap;
use std::fmt;
use std::sync::Arc;

use indexmap::IndexMap;
use js_compat::{JsObject, JsValue, stringify};

use super::check::Bag;
use super::{Inner, Kind, Schema};

const DRAFT: &str = "https://json-schema.org/draft/2020-12/schema";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Io {
    Input,
    Output,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JsonSchemaError(String);

impl fmt::Display for JsonSchemaError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for JsonSchemaError {}

type Map = IndexMap<String, Node>;

/// JSON under construction. `Seen` is a reference to another schema's JSON, which may still change.
#[derive(Clone)]
enum Node {
    Value(JsValue),
    List(Vec<Node>),
    Map(Map),
    Seen(usize),
}

impl<T: Into<JsValue>> From<T> for Node {
    fn from(value: T) -> Self {
        Self::Value(value.into())
    }
}

enum Source {
    Unset,
    Schema(usize),
    Flattened,
}

struct Seen {
    schema: Schema,
    json: Map,
    def: Option<Map>,
    def_id: Option<String>,
    source: Source,
}

struct Generator {
    io: Io,
    seen: Vec<Seen>,
    index: HashMap<*const Inner, usize>,
    unnamed: usize,
}

impl Schema {
    pub fn to_json_schema(&self, io: Io) -> Result<JsObject, JsonSchemaError> {
        let mut generator = Generator { io, seen: Vec::new(), index: HashMap::new(), unnamed: 0 };
        generator.process(self)?;
        generator.extract_defs();
        generator.finalize()
    }

    fn is_transforming(&self) -> bool {
        match &self.0.kind {
            Kind::Transform(_) | Kind::Codec { .. } => true,
            Kind::Array(inner)
            | Kind::Optional(inner)
            | Kind::Nullable(inner)
            | Kind::NonOptional(inner)
            | Kind::Readonly(inner)
            | Kind::Default { inner, .. }
            | Kind::Prefault { inner, .. } => inner.is_transforming(),
            Kind::Record { key, value } => key.is_transforming() || value.is_transforming(),
            Kind::Pipe { input, output } => input.is_transforming() || output.is_transforming(),
            Kind::Object { shape, .. } => shape.iter().any(|(_, schema)| schema.is_transforming()),
            Kind::Union { options } | Kind::Discriminated { options, .. } => {
                options.iter().any(Schema::is_transforming)
            }
            _ => false,
        }
    }
}

fn string_json(bag: &Bag) -> Map {
    let mut json = Map::from([("type".to_owned(), "string".into())]);
    if let Some(minimum) = bag.minimum {
        json.insert("minLength".to_owned(), minimum.into());
    }
    if let Some(maximum) = bag.maximum {
        json.insert("maxLength".to_owned(), maximum.into());
    }
    match bag.format {
        None | Some("regex" | "time") => {}
        Some("guid") => drop(json.insert("format".to_owned(), "uuid".into())),
        Some("url") => drop(json.insert("format".to_owned(), "uri".into())),
        Some("datetime") => drop(json.insert("format".to_owned(), "date-time".into())),
        Some(format) => drop(json.insert("format".to_owned(), format.into())),
    }
    match bag.patterns.as_slice() {
        [] => {}
        [only] => drop(json.insert("pattern".to_owned(), only.source().into())),
        patterns => {
            let all = patterns.iter().map(|pattern| JsObject::new().with("pattern", pattern.source()).into());
            json.insert("allOf".to_owned(), Node::List(all.collect()));
        }
    }
    json
}

fn number_json(bag: &Bag) -> Map {
    let kind = if bag.format.is_some_and(|format| format.contains("int")) { "integer" } else { "number" };
    let mut json = Map::from([("type".to_owned(), kind.into())]);
    let exclusive_minimum = bag.exclusive_minimum.filter(|limit| *limit >= bag.minimum.unwrap_or(f64::NEG_INFINITY));
    let exclusive_maximum = bag.exclusive_maximum.filter(|limit| *limit <= bag.maximum.unwrap_or(f64::INFINITY));
    let bounds = [
        ("exclusiveMinimum", exclusive_minimum),
        ("minimum", bag.minimum.filter(|_| exclusive_minimum.is_none())),
        ("exclusiveMaximum", exclusive_maximum),
        ("maximum", bag.maximum.filter(|_| exclusive_maximum.is_none())),
        ("multipleOf", bag.multiple_of),
    ];
    for (key, bound) in bounds {
        if let Some(bound) = bound {
            json.insert(key.to_owned(), bound.into());
        }
    }
    json
}

fn common_type(values: &[JsValue]) -> Option<&'static str> {
    let all = |test: fn(&JsValue) -> bool| values.iter().all(test);
    match () {
        () if all(|value| value.as_f64().is_some()) => Some("number"),
        () if all(|value| value.as_str().is_some()) => Some("string"),
        () if all(|value| value.as_bool().is_some()) => Some("boolean"),
        () if all(|value| matches!(value, JsValue::Null)) => Some("null"),
        () => None,
    }
}

fn enum_json(values: &[JsValue]) -> Map {
    let mut json = Map::new();
    if let Some(kind) = common_type(values) {
        json.insert("type".to_owned(), kind.into());
    }
    json.insert("enum".to_owned(), values.to_vec().into());
    json
}

fn unrepresentable(what: &str) -> JsonSchemaError {
    JsonSchemaError(format!("{what} cannot be represented in JSON Schema"))
}

impl Generator {
    fn process(&mut self, schema: &Schema) -> Result<usize, JsonSchemaError> {
        let identity = Arc::as_ptr(&schema.0);
        if let Some(&known) = self.index.get(&identity) {
            return Ok(known);
        }
        let index = self.seen.len();
        self.index.insert(identity, index);
        self.seen.push(Seen {
            schema: schema.clone(),
            json: Map::new(),
            def: None,
            def_id: None,
            source: Source::Unset,
        });
        let mut json = self.process_kind(schema, index)?;
        if let Some(parent) = &schema.0.parent {
            let parent = self.process(parent)?;
            if matches!(self.seen[index].source, Source::Unset) {
                self.seen[index].source = Source::Schema(parent);
            }
        }
        let meta = schema.registered_meta();
        json.extend(meta.iter().map(|(key, value)| (key.to_owned(), value.clone().into())));
        let prefault = json.shift_remove("_prefault");
        if self.io == Io::Input {
            if schema.is_transforming() {
                json.shift_remove("examples");
                json.shift_remove("default");
            }
            if let Some(prefault) = prefault {
                json.entry("default".to_owned()).or_insert(prefault);
            }
        }
        self.seen[index].json = json;
        Ok(index)
    }

    fn inherit(&mut self, index: usize, inner: &Schema) -> Result<Map, JsonSchemaError> {
        let inner = self.process(inner)?;
        self.seen[index].source = Source::Schema(inner);
        Ok(Map::new())
    }

    fn list(&mut self, options: &[Schema]) -> Result<Node, JsonSchemaError> {
        let options = options.iter().map(|option| self.process(option).map(Node::Seen));
        options.collect::<Result<Vec<_>, _>>().map(Node::List)
    }

    fn process_kind(&mut self, schema: &Schema, index: usize) -> Result<Map, JsonSchemaError> {
        let bag = &schema.0.bag;
        let mut json = Map::new();
        match &schema.0.kind {
            Kind::String { .. } => return Ok(string_json(bag)),
            Kind::Number { .. } => return Ok(number_json(bag)),
            Kind::Boolean { .. } => drop(json.insert("type".to_owned(), "boolean".into())),
            Kind::Null => drop(json.insert("type".to_owned(), "null".into())),
            Kind::Unknown | Kind::Any => {}
            Kind::Never => drop(json.insert("not".to_owned(), Node::Map(Map::new()))),
            Kind::Date => return Err(unrepresentable("Date")),
            Kind::Transform(_) => return Err(unrepresentable("Transforms")),
            Kind::Enum(values) => return Ok(enum_json(values)),
            Kind::Literal(values) => match values.as_slice() {
                [value] => {
                    let kind = common_type(values).ok_or_else(|| unrepresentable("Literal `undefined`"))?;
                    json.insert("type".to_owned(), kind.into());
                    json.insert("const".to_owned(), value.clone().into());
                }
                values => return Ok(enum_json(values)),
            },
            Kind::Array(element) => {
                if let Some(minimum) = bag.minimum {
                    json.insert("minItems".to_owned(), minimum.into());
                }
                if let Some(maximum) = bag.maximum {
                    json.insert("maxItems".to_owned(), maximum.into());
                }
                json.insert("type".to_owned(), "array".into());
                json.insert("items".to_owned(), Node::Seen(self.process(element)?));
            }
            Kind::Object { shape, catchall } => return self.object_json(shape, catchall.as_ref()),
            Kind::Record { key, value } => {
                json.insert("type".to_owned(), "object".into());
                json.insert("propertyNames".to_owned(), Node::Seen(self.process(key)?));
                json.insert("additionalProperties".to_owned(), Node::Seen(self.process(value)?));
                let mut keys = key.values().unwrap_or_default();
                keys.retain(|key| matches!(key, JsValue::String(_) | JsValue::Number(_)));
                if !keys.is_empty() {
                    json.insert("required".to_owned(), keys.into());
                }
            }
            Kind::Union { options } => drop(json.insert("anyOf".to_owned(), self.list(options)?)),
            Kind::Discriminated { options, .. } => drop(json.insert("oneOf".to_owned(), self.list(options)?)),
            Kind::Nullable(inner) => {
                let inner = Node::Seen(self.process(inner)?);
                let null = JsObject::new().with("type", "null").into();
                json.insert("anyOf".to_owned(), Node::List(vec![inner, null]));
            }
            Kind::Optional(inner) | Kind::NonOptional(inner) => return self.inherit(index, inner),
            Kind::Default { inner, value } => {
                json = self.inherit(index, inner)?;
                json.insert("default".to_owned(), value.clone().into());
            }
            Kind::Prefault { inner, value } => {
                json = self.inherit(index, inner)?;
                json.insert("_prefault".to_owned(), value.clone().into());
            }
            Kind::Readonly(inner) => {
                json = self.inherit(index, inner)?;
                json.insert("readOnly".to_owned(), true.into());
            }
            Kind::Pipe { input, output } | Kind::Codec { input, output, .. } => {
                let from_output = self.io == Io::Output || matches!(input.0.kind, Kind::Transform(_));
                return self.inherit(index, if from_output { output } else { input });
            }
        }
        Ok(json)
    }

    fn object_json(&mut self, shape: &[(Box<str>, Schema)], catchall: Option<&Schema>) -> Result<Map, JsonSchemaError> {
        let mut json = Map::from([("type".to_owned(), "object".into())]);
        let mut properties = Map::new();
        for (key, schema) in shape {
            properties.insert(key.to_string(), Node::Seen(self.process(schema)?));
        }
        json.insert("properties".to_owned(), Node::Map(properties));
        let optional = |schema: &Schema| match self.io {
            Io::Input => schema.accepts_absence(),
            Io::Output => schema.yields_absence(),
        };
        let required: Vec<&str> = shape.iter().filter(|(_, schema)| !optional(schema)).map(|(key, _)| &**key).collect();
        if !required.is_empty() {
            json.insert("required".to_owned(), required.into());
        }
        match catchall {
            Some(catchall) if !matches!(catchall.0.kind, Kind::Never) => {
                json.insert("additionalProperties".to_owned(), Node::Seen(self.process(catchall)?));
            }
            None if self.io == Io::Input => {}
            _ => drop(json.insert("additionalProperties".to_owned(), false.into())),
        }
        Ok(json)
    }

    fn extract_defs(&mut self) {
        for index in 0..self.seen.len() {
            let is_root = index == 0;
            if !is_root && self.seen[index].schema.meta_id().is_none() || self.seen[index].json.contains_key("$ref") {
                continue;
            }
            let reference = if is_root {
                "#".to_owned()
            } else {
                let id = match self.seen[index].json.get("id") {
                    Some(Node::Value(JsValue::String(id))) => id.clone(),
                    _ => {
                        self.unnamed += 1;
                        format!("__schema{}", self.unnamed - 1)
                    }
                };
                self.seen[index].def_id = Some(id.clone());
                format!("#/$defs/{id}")
            };
            let seen = &mut self.seen[index];
            seen.def = Some(std::mem::take(&mut seen.json));
            seen.json.insert("$ref".to_owned(), reference.into());
        }
    }

    fn emitted(&self, index: usize) -> &Map {
        let seen = &self.seen[index];
        seen.def.as_ref().unwrap_or(&seen.json)
    }

    fn emitted_mut(&mut self, index: usize) -> &mut Map {
        let seen = &mut self.seen[index];
        seen.def.as_mut().unwrap_or(&mut seen.json)
    }

    fn drop_repeated(&mut self, index: usize, source: usize) {
        let Some(def) = &self.seen[source].def else { return };
        let same = |key: &str, node: &Node| {
            def.get(key).is_some_and(|other| stringify(&self.resolve(node)) == stringify(&self.resolve(other)))
        };
        let repeated: Vec<String> = self
            .emitted(index)
            .iter()
            .filter(|(key, node)| !matches!(key.as_str(), "$ref" | "allOf") && same(key, node))
            .map(|(key, _)| key.clone())
            .collect();
        self.emitted_mut(index).retain(|key, _| !repeated.contains(key));
    }

    fn flatten(&mut self, index: usize) {
        let source = match std::mem::replace(&mut self.seen[index].source, Source::Flattened) {
            Source::Flattened => return,
            Source::Unset => None,
            Source::Schema(source) => Some(source),
        };
        let parent = self.seen[index].schema.0.parent.as_ref().map(|parent| self.index[&Arc::as_ptr(&parent.0)]);
        if let Some(source) = source {
            self.flatten(source);
            self.inherit_from(index, source, parent == Some(source));
        }
        if let Some(parent) = parent.filter(|parent| Some(*parent) != source) {
            self.flatten(parent);
            if let Some(reference) = self.seen[parent].json.get("$ref").cloned() {
                self.emitted_mut(index).insert("$ref".to_owned(), reference);
                self.drop_repeated(index, parent);
            }
        }
    }

    fn inherit_from(&mut self, index: usize, source: usize, is_parent: bool) {
        let own = self.emitted(index).clone();
        let inherited = self.seen[source].json.clone();
        let refers = inherited.contains_key("$ref");
        let json = self.emitted_mut(index);
        json.extend(inherited);
        json.extend(own.clone());
        if is_parent {
            json.retain(|key, _| matches!(key.as_str(), "$ref" | "allOf") || own.contains_key(key));
        }
        if refers {
            self.drop_repeated(index, source);
        }
    }

    fn finalize(mut self) -> Result<JsObject, JsonSchemaError> {
        for index in (0..self.seen.len()).rev() {
            self.flatten(index);
        }
        let mut result = JsObject::new().with("$schema", DRAFT);
        result.extend(self.resolve_map(self.emitted(0)));
        if let Some(id) = self.seen[0].schema.meta_id()
            && result.get("id").and_then(JsValue::as_str) == Some(&id)
        {
            result.remove("id");
        }
        let mut defs = JsObject::new();
        for seen in &self.seen {
            let (Some(def), Some(id)) = (&seen.def, &seen.def_id) else { continue };
            let mut def = self.resolve_map(def);
            if def.get("id").and_then(JsValue::as_str) == Some(id) {
                def.remove("id");
            }
            let def = JsValue::from(def);
            if defs.get(id).is_some_and(|known| *known != def) {
                return Err(JsonSchemaError(format!(
                    "Duplicate schema id \"{id}\" detected during JSON Schema conversion. Two different schemas cannot \
                     share the same id when converted together."
                )));
            }
            defs.insert(id.as_str(), def);
        }
        if !defs.is_empty() {
            result.insert("$defs", defs);
        }
        Ok(result)
    }

    fn resolve_map(&self, map: &Map) -> JsObject {
        map.iter().map(|(key, node)| (key.as_str(), self.resolve(node))).collect()
    }

    fn resolve(&self, node: &Node) -> JsValue {
        match node {
            Node::Value(value) => value.clone(),
            Node::List(nodes) => nodes.iter().map(|node| self.resolve(node)).collect::<Vec<_>>().into(),
            Node::Map(map) => self.resolve_map(map).into(),
            Node::Seen(index) => self.resolve_map(&self.seen[*index].json).into(),
        }
    }
}
