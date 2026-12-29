use std::fmt;

use http::Method;
use indexmap::IndexMap;
use js_compat::{JsObject, JsValue};

use super::convert::{downgrade, fix_references};
use super::dto::{Dto, DtoJson};
use crate::schema::JsonSchemaError;

/// Keys swagger moves from a parameter into its schema, in the order it writes them.
const SCHEMA_KEYS: [&str; 25] = [
    "properties",
    "patternProperties",
    "additionalProperties",
    "minimum",
    "maximum",
    "maxProperties",
    "minItems",
    "minProperties",
    "maxItems",
    "minLength",
    "maxLength",
    "exclusiveMaximum",
    "exclusiveMinimum",
    "uniqueItems",
    "multipleOf",
    "title",
    "format",
    "pattern",
    "nullable",
    "default",
    "example",
    "oneOf",
    "anyOf",
    "type",
    "items",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArgumentType {
    String,
    Number,
    Boolean,
    /// A union or unknown type; swagger documents it only when it is also declared.
    Object,
}

impl ArgumentType {
    fn name(self) -> &'static str {
        match self {
            Self::String => "string",
            Self::Number => "number",
            Self::Boolean => "boolean",
            Self::Object => "object",
        }
    }
}

#[derive(Clone)]
pub enum Argument {
    Path(&'static str, ArgumentType),
    Query(&'static str, ArgumentType),
    Header(&'static str, ArgumentType),
    PathDto(Dto),
    QueryDto(Dto),
    Body(Dto),
}

#[derive(Clone)]
pub struct DeclaredParameter {
    pub name: &'static str,
    pub location: &'static str,
    pub required: bool,
    pub kind: ArgumentType,
    pub description: Option<&'static str>,
}

impl DeclaredParameter {
    pub fn query(name: &'static str, required: bool) -> Self {
        Self { name, location: "query", required, kind: ArgumentType::String, description: None }
    }

    pub fn path(name: &'static str) -> Self {
        Self { location: "path", ..Self::query(name, true) }
    }

    pub fn kind(self, kind: ArgumentType) -> Self {
        Self { kind, ..self }
    }

    pub fn describe(self, description: &'static str) -> Self {
        Self { description: Some(description), ..self }
    }
}

#[derive(Clone)]
pub enum ResponseDoc {
    Dto { dto: Dto, is_array: bool, description: &'static str },
    Raw(JsObject),
}

#[derive(Clone)]
pub struct Operation {
    method: Method,
    path: String,
    id: String,
    tag: String,
    status: u16,
    about: JsObject,
    arguments: Vec<Argument>,
    declared: Vec<DeclaredParameter>,
    declared_body: Option<Dto>,
    responses: Vec<(u16, ResponseDoc)>,
}

impl Operation {
    /// `pattern` is the full Express pattern, such as `/api/connections/:id`.
    pub fn new(method: Method, pattern: &str, id: impl Into<String>, tag: impl Into<String>) -> Self {
        let status = if method == Method::POST { 201 } else { 200 };
        Self {
            method,
            path: document_path(pattern),
            id: id.into(),
            tag: tag.into(),
            status,
            about: JsObject::new(),
            arguments: Vec::new(),
            declared: Vec::new(),
            declared_body: None,
            responses: Vec::new(),
        }
    }

    pub fn status(self, status: u16) -> Self {
        Self { status, ..self }
    }

    pub fn about(self, options: JsObject) -> Self {
        let mut about = JsObject::new().with("summary", "");
        about.extend(options);
        Self { about, ..self }
    }

    pub fn argument(mut self, argument: Argument) -> Self {
        self.arguments.push(argument);
        self
    }

    /// In the order Reflect returns them: the decorator closest to the method first.
    pub fn declare(mut self, parameter: DeclaredParameter) -> Self {
        self.declared.push(parameter);
        self
    }

    pub fn declare_body(self, dto: Dto) -> Self {
        Self { declared_body: Some(dto), ..self }
    }

    pub fn respond(mut self, status: u16, dto: Dto) -> Self {
        self.responses.push((status, ResponseDoc::Dto { dto, is_array: false, description: "" }));
        self
    }

    pub fn respond_with(mut self, status: u16, response: ResponseDoc) -> Self {
        self.responses.push((status, response));
        self
    }

    fn body(&self) -> Option<&Dto> {
        let argument = self.arguments.iter().find_map(|argument| match argument {
            Argument::Body(dto) => Some(dto),
            _ => None,
        });
        self.declared_body.as_ref().or(argument)
    }
}

fn document_path(pattern: &str) -> String {
    let segment = |segment: &str| match segment.strip_prefix(':') {
        Some(name) => format!("{{{name}}}"),
        None => segment.to_owned(),
    };
    pattern.split('/').map(segment).collect::<Vec<_>>().join("/")
}

pub struct DocumentInfo<'a> {
    pub title: &'a str,
    pub description: &'a str,
    pub servers: &'a [&'a str],
}

#[derive(Debug, PartialEq, Eq)]
pub enum DocumentError {
    Schema { dto: String, error: JsonSchemaError },
    ConflictingSchemas(String),
}

impl fmt::Display for DocumentError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Schema { dto, error } => write!(formatter, "[{dto}] {error}"),
            Self::ConflictingSchemas(name) => write!(formatter, "Found multiple schemas with name `{name}`"),
        }
    }
}

impl std::error::Error for DocumentError {}

#[derive(Default)]
struct Components(JsObject);

impl Components {
    fn register(&mut self, name: String, schema: JsObject) -> Result<(), DocumentError> {
        let schema = JsValue::from(schema);
        if self.0.get(&name).is_some_and(|known| *known != schema) {
            return Err(DocumentError::ConflictingSchemas(name));
        }
        self.0.insert(name, schema);
        Ok(())
    }
}

fn json_of(dto: &Dto) -> Result<DtoJson, DocumentError> {
    dto.json().map_err(|error| DocumentError::Schema { dto: dto.name().to_owned(), error })
}

fn reference_to(dto: &Dto) -> JsObject {
    JsObject::new().with("$ref", format!("#/components/schemas/{}", dto.component_name()))
}

fn json_content(schema: JsObject) -> JsObject {
    JsObject::new().with("application/json", JsObject::new().with("schema", schema))
}

fn simple_parameter(name: &str, location: &str, required: bool) -> JsObject {
    JsObject::new().with("name", name).with("required", required).with("in", location)
}

struct Parameter {
    name: String,
    location: &'static str,
    json: JsObject,
}

impl Parameter {
    fn simple(name: &str, location: &'static str, kind: ArgumentType) -> Self {
        let schema = JsObject::new().with("type", kind.name());
        let json = simple_parameter(name, location, true).with("schema", schema);
        Self { name: name.to_owned(), location, json }
    }

    fn from_property(name: &str, location: &'static str, property: &JsObject, dto: &DtoJson, required: bool) -> Self {
        let mut json = simple_parameter(name, location, required);
        let mut schema = JsObject::new();
        for key in SCHEMA_KEYS {
            if let Some(value) = property.get(key) {
                schema.insert(key, value.clone());
            }
        }
        for key in ["enum", "$ref"] {
            if let Some(value) = property.get(key) {
                schema.insert(key, value.clone());
            }
        }
        let is_object = schema.get("type").and_then(JsValue::as_str) == Some("object");
        for (key, value) in property.iter() {
            match key {
                "const" => drop(schema.insert(key, value.clone())),
                "required" if is_object => drop(schema.insert(key, value.clone())),
                "enum" | "$ref" => {}
                _ if SCHEMA_KEYS.contains(&key) => {}
                _ => drop(json.insert(key, value.clone())),
            }
        }
        if dto.traits.has_references {
            schema = fix_references(schema, "");
        }
        if dto.traits.uses_newer_syntax {
            schema = downgrade(schema);
        }
        json.insert("schema", schema);
        if is_object && location == "query" {
            json.insert("style", "deepObject");
        }
        Self { name: name.to_owned(), location, json }
    }

    fn declare(&mut self, declared: &DeclaredParameter) {
        self.json.insert("required", declared.required);
        let schema = self.json.remove("schema");
        if let Some(description) = declared.description {
            self.json.insert("description", description);
        }
        if let Some(JsValue::Object(schema)) = schema {
            self.json.insert("schema", schema.with("type", declared.kind.name()));
        }
    }
}

#[derive(Default)]
struct Builder {
    components: Components,
    parameter_definitions: Vec<(String, JsObject)>,
}

impl Builder {
    fn dto_parameters(&mut self, dto: &Dto, location: &'static str) -> Result<Vec<Parameter>, DocumentError> {
        let json = json_of(dto)?;
        let parameters = json
            .properties()
            .map(|(name, property)| Parameter::from_property(name, location, &property, &json, json.requires(name)))
            .collect::<Vec<_>>();
        for (id, definition) in json.definitions.iter().filter(|_| !parameters.is_empty()) {
            self.parameter_definitions.push((id.clone(), downgrade(fix_references(definition.clone(), ""))));
        }
        Ok(parameters)
    }

    fn parameters(&mut self, operation: &Operation) -> Result<Vec<JsValue>, DocumentError> {
        let mut parameters = Vec::new();
        for argument in &operation.arguments {
            match argument {
                Argument::Path(_, ArgumentType::Object)
                | Argument::Query(_, ArgumentType::Object)
                | Argument::Header(_, ArgumentType::Object)
                | Argument::Body(_) => {}
                Argument::Path(name, kind) => parameters.push(Parameter::simple(name, "path", *kind)),
                Argument::Query(name, kind) => parameters.push(Parameter::simple(name, "query", *kind)),
                Argument::Header(name, kind) => parameters.push(Parameter::simple(name, "header", *kind)),
                Argument::PathDto(dto) => parameters.append(&mut self.dto_parameters(dto, "path")?),
                Argument::QueryDto(dto) => parameters.append(&mut self.dto_parameters(dto, "query")?),
            }
        }
        for declared in &operation.declared {
            let is_same =
                |parameter: &&mut Parameter| parameter.name == declared.name && parameter.location == declared.location;
            if let Some(parameter) = parameters.iter_mut().find(is_same) {
                parameter.declare(declared);
            } else {
                let mut parameter = Parameter::simple(declared.name, declared.location, declared.kind);
                parameter.declare(declared);
                parameters.push(parameter);
            }
        }
        Ok(parameters.into_iter().map(|parameter| parameter.json.into()).collect())
    }

    fn register(&mut self, dto: &Dto) -> Result<(), DocumentError> {
        for (name, schema) in json_of(dto)?.components(&dto.component_name()) {
            self.components.register(name, schema)?;
        }
        Ok(())
    }

    fn response(&mut self, response: &ResponseDoc) -> Result<JsObject, DocumentError> {
        Ok(match response {
            ResponseDoc::Raw(response) => response.clone(),
            ResponseDoc::Dto { dto, is_array, description } => {
                self.register(dto)?;
                let mut schema = reference_to(dto);
                if *is_array {
                    schema = JsObject::new().with("type", "array").with("items", schema);
                }
                JsObject::new().with("description", *description).with("content", json_content(schema))
            }
        })
    }

    fn operation(&mut self, operation: &Operation) -> Result<JsObject, DocumentError> {
        let parameters = self.parameters(operation)?;
        let mut definition = operation.about.clone();
        if !definition.contains_key("operationId") {
            definition.insert("operationId", operation.id.as_str());
        }
        definition.insert("parameters", parameters);
        if let Some(body) = operation.body() {
            self.register(body)?;
            let content = json_content(reference_to(body));
            definition.insert("requestBody", JsObject::new().with("required", true).with("content", content));
        }
        let mut responses = JsObject::new();
        for (status, response) in &operation.responses {
            responses.insert(status.to_string(), self.response(response)?);
        }
        if responses.is_empty() {
            responses.insert(operation.status.to_string(), JsObject::new().with("description", ""));
        }
        definition.insert("responses", responses);
        definition.insert("tags", vec![operation.tag.as_str()]);
        let mut keys: Vec<(&str, &JsValue)> = definition.iter().collect();
        keys.sort_by_key(|(key, _)| *key);
        Ok(keys.into_iter().map(|(key, value)| (key, value.clone())).collect())
    }

    fn build(mut self, info: &DocumentInfo<'_>, operations: &[Operation]) -> Result<JsObject, DocumentError> {
        let mut paths: IndexMap<&str, JsObject> = IndexMap::new();
        let mut parameter_definitions = Vec::new();
        for operation in operations {
            let definition = self.operation(operation)?;
            let entry = paths.entry(&operation.path);
            let position = (entry.index(), cleanup_rank(&operation.method));
            entry.or_default().insert(operation.method.as_str().to_ascii_lowercase(), definition);
            parameter_definitions.push((position, std::mem::take(&mut self.parameter_definitions)));
        }
        parameter_definitions.sort_by_key(|(position, _)| *position);
        for (name, definition) in parameter_definitions.into_iter().flat_map(|(_, definitions)| definitions) {
            self.components.register(name, definition)?;
        }
        let servers: Vec<JsObject> = info.servers.iter().map(|url| JsObject::new().with("url", *url)).collect();
        let info = JsObject::new()
            .with("title", info.title)
            .with("description", info.description)
            .with("version", "1.0.0")
            .with("contact", JsObject::new());
        Ok(JsObject::new()
            .with("openapi", "3.0.0")
            .with("paths", paths.into_iter().collect::<JsObject>())
            .with("info", info)
            .with("tags", Vec::<JsValue>::new())
            .with("servers", servers)
            .with("components", JsObject::new().with("schemas", self.components.0)))
    }
}

/// `cleanupOpenApiDoc` registers the definitions parameters use in this order of methods.
fn cleanup_rank(method: &Method) -> usize {
    ["GET", "PATCH", "POST", "DELETE", "PUT", "HEAD"].iter().position(|name| *name == method.as_str()).unwrap_or(6)
}

impl DocumentInfo<'_> {
    /// `cleanupOpenApiDoc(SwaggerModule.createDocument(app, config))` for the documented routes, in registration order.
    pub fn document(&self, operations: &[Operation]) -> Result<JsObject, DocumentError> {
        Builder::default().build(self, operations)
    }
}
