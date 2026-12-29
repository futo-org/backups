use component::{FromJs, ToJs};
use js_compat::{JsObject, JsValue};

use super::convert::{Traits, clean_references, downgrade, fix_references, traits};
use crate::schema::{Io, JsonSchemaError, Schema, Zod, ZodError};

/// A class made by `createZodDto(schema, { codec })`.
#[derive(Clone)]
pub struct Dto {
    name: String,
    schema: Schema,
    codec: bool,
    io: Io,
}

/// A model whose zod schema `#[derive(Zod)]` made from its fields.
pub trait ZodDto: Zod + FromJs + ToJs {
    fn dto() -> &'static Dto;

    fn validate(value: JsValue) -> component::Result<Self> {
        Self::from_js(Self::dto().validate(value)?)
    }

    fn serialize(&self) -> component::Result<JsValue> {
        Self::dto().serialize(self.to_js())
    }
}

pub(super) struct DtoJson {
    pub schema: JsObject,
    pub definitions: Vec<(String, JsObject)>,
    pub is_wrapped: bool,
    pub is_output: bool,
    pub traits: Traits,
}

const PROPERTY_BAG_KEYS: [&str; 5] = ["type", "properties", "required", "additionalProperties", "id"];

impl Dto {
    pub fn new(name: impl Into<String>, schema: Schema) -> Self {
        Self { name: name.into(), schema, codec: false, io: Io::Input }
    }

    /// `createZodDto(schema, { codec: true })`: responses are encoded instead of parsed.
    pub fn codec(name: impl Into<String>, schema: Schema) -> Self {
        Self { codec: true, ..Self::new(name, schema) }
    }

    pub fn output(&self) -> Self {
        Self { name: format!("{}_Output", self.name), codec: false, io: Io::Output, ..self.clone() }
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn schema(&self) -> &Schema {
        &self.schema
    }

    pub fn validate(&self, value: JsValue) -> component::Result<JsValue> {
        self.schema.parse(value).map_err(ZodError::into_validation_exception)
    }

    pub fn serialize(&self, value: JsValue) -> component::Result<JsValue> {
        let serialized = if self.codec { self.schema.encode(value) } else { self.schema.parse(value) };
        serialized.map_err(ZodError::into_serialization_exception)
    }

    pub(super) fn component_name(&self) -> String {
        match (self.schema.meta_id(), self.io) {
            (Some(id), Io::Output) => format!("{id}_Output"),
            (Some(id), Io::Input) => id,
            (None, _) => self.name.clone(),
        }
    }

    pub(super) fn json(&self) -> Result<DtoJson, JsonSchemaError> {
        let is_output = self.io == Io::Output;
        let mut generated = self.schema.to_json_schema(self.io)?;
        generated.remove("$schema");
        let definitions = match generated.remove("$defs") {
            Some(JsValue::Object(definitions)) => definitions,
            _ => JsObject::new(),
        };
        let rename = |(id, definition): (&str, &JsValue)| {
            let name = if is_output { format!("{id}_Output") } else { id.to_owned() };
            (name, clean_references(definition.as_object().cloned().unwrap_or_default(), is_output))
        };
        let definitions = definitions.iter().map(rename).collect();
        let generated = clean_references(generated, is_output);
        let has_properties = generated.get("type").and_then(JsValue::as_str) == Some("object")
            && generated
                .get("properties")
                .and_then(JsValue::as_object)
                .is_some_and(|properties| !properties.is_empty());
        let schema = if has_properties {
            generated
        } else {
            JsObject::new().with("type", "object").with("properties", JsObject::new().with("root", generated))
        };
        let traits = traits(&schema);
        Ok(DtoJson { schema, definitions, is_wrapped: !has_properties, is_output, traits })
    }
}

/// Swagger puts `type` first unless the class has a parent, which every DTO but `Dto.Output` does.
fn type_first(property: &JsObject) -> JsObject {
    let mut ordered = JsObject::new();
    if let Some(kind) = property.get("type") {
        ordered.insert("type", kind.clone());
    }
    ordered.extend(property.clone());
    ordered
}

impl DtoJson {
    pub fn properties(&self) -> impl Iterator<Item = (&str, JsObject)> {
        let properties = self.schema.get("properties").and_then(JsValue::as_object);
        properties.into_iter().flat_map(JsObject::iter).map(|(key, property)| {
            let property = property.as_object().cloned().unwrap_or_default();
            (key, if self.is_output { type_first(&property) } else { property })
        })
    }

    pub fn requires(&self, property: &str) -> bool {
        let required = self.schema.get("required").and_then(JsValue::as_array).unwrap_or_default();
        required.iter().any(|name| name.as_str() == Some(property))
    }

    pub fn components(self, name: &str) -> Vec<(String, JsObject)> {
        let properties: JsObject = self.properties().collect();
        let mut component = JsObject::new().with("type", "object").with("properties", properties);
        let required: Vec<&str> =
            self.properties().map(|(key, _)| key).filter(|key| self.requires(key)).collect::<Vec<_>>();
        if !required.is_empty() {
            component.insert("required", required);
        }
        for (key, value) in self.schema.iter().filter(|(key, _)| !PROPERTY_BAG_KEYS.contains(key)) {
            component.insert(key, value.clone());
        }
        if let Some(additional @ JsValue::Bool(_)) = self.schema.get("additionalProperties") {
            component.insert("additionalProperties", additional.clone());
        }
        if self.traits.has_references {
            component = fix_references(component, name);
        }
        if self.traits.uses_newer_syntax {
            component = downgrade(component);
        }
        if self.is_wrapped
            && let Some(JsValue::Object(root)) = component.get_mut("properties").and_then(|properties| match properties
            {
                JsValue::Object(properties) => properties.remove("root"),
                _ => None,
            })
        {
            component = root;
        }
        let mut components: Vec<_> = self
            .definitions
            .into_iter()
            .map(|(id, definition)| (id, downgrade(fix_references(definition, name))))
            .collect();
        components.push((name.to_owned(), component));
        components
    }
}
