use js_compat::{JsObject, JsValue};

type Visit<'a> = &'a mut dyn FnMut(JsObject) -> JsObject;

fn is_type(schema: &JsObject, name: &str) -> bool {
    schema.get("type").and_then(JsValue::as_str) == Some(name)
}

fn visit_child(value: &mut JsValue, visit: Visit<'_>) {
    if let JsValue::Object(child) = value {
        *child = walk(std::mem::take(child), visit);
    }
}

fn visit_children(value: Option<&mut JsValue>, visit: Visit<'_>) {
    match value {
        Some(JsValue::Array(children)) => children.iter_mut().for_each(|child| visit_child(child, visit)),
        Some(child) => visit_child(child, visit),
        None => {}
    }
}

/// `walkJsonSchema` of nestjs-zod: `visit` sees a schema before its children.
pub(super) fn walk(schema: JsObject, visit: Visit<'_>) -> JsObject {
    let mut schema = visit(schema);
    if is_type(&schema, "object")
        && let Some(JsValue::Object(properties)) = schema.get_mut("properties")
    {
        let keys: Vec<String> = properties.iter().map(|(key, _)| key.to_owned()).collect();
        for key in keys {
            visit_children(properties.get_mut(&key), visit);
        }
    }
    if is_type(&schema, "array") {
        visit_children(schema.get_mut("items"), visit);
    }
    for key in ["oneOf", "anyOf", "allOf", "additionalProperties", "propertyNames"] {
        visit_children(schema.get_mut(key), visit);
    }
    schema
}

fn reference(schema: &JsObject) -> Option<&str> {
    schema.get("$ref").and_then(JsValue::as_str).filter(|reference| !reference.is_empty())
}

/// Points `#/$defs/…` and `#` at `#/components/schemas/…`.
pub(super) fn fix_references(schema: JsObject, root: &str) -> JsObject {
    walk(schema, &mut |mut schema| {
        let fixed = match reference(&schema) {
            Some("#") => Some(format!("#/components/schemas/{root}")),
            Some(other) => Some(other.replacen("#/$defs/", "#/components/schemas/", 1)),
            None => None,
        };
        if let Some(fixed) = fixed {
            schema.insert("$ref", fixed);
        }
        schema
    })
}

/// Drops `id` and, for output schemas, renames references to their `_Output` definitions.
pub(super) fn clean_references(schema: JsObject, is_output: bool) -> JsObject {
    walk(schema, &mut |mut schema| {
        let renamed = reference(&schema)
            .filter(|reference| is_output && reference.starts_with("#/$defs/") && reference.len() > 8)
            .map(|reference| format!("{reference}_Output"));
        if let Some(renamed) = renamed {
            schema.insert("$ref", renamed);
        }
        schema.remove("id");
        schema
    })
}

pub(super) struct Traits {
    pub has_references: bool,
    pub uses_newer_syntax: bool,
}

/// What `getSchemaMetadata` of nestjs-zod reports.
pub(super) fn traits(schema: &JsObject) -> Traits {
    let mut found = Traits { has_references: false, uses_newer_syntax: false };
    walk(schema.clone(), &mut |schema| {
        let number = |key: &str| schema.get(key).is_some_and(|value| value.as_f64().is_some());
        found.uses_newer_syntax |= is_type(&schema, "null")
            || schema.get("const").is_some_and(crate::js::to_boolean)
            || schema.get("id").is_some_and(crate::js::to_boolean)
            || schema.contains_key("propertyNames")
            || number("exclusiveMinimum")
            || number("exclusiveMaximum");
        found.has_references |= reference(&schema).is_some();
        schema
    });
    found
}

fn is_null_type(schema: &JsValue) -> bool {
    schema.as_object().is_some_and(|schema| is_type(schema, "null"))
}

fn merge_nullable(sole: JsValue, rest: JsObject) -> JsObject {
    let JsValue::Object(sole) = sole else { return rest };
    if reference(&sole).is_some() && sole.len() == 1 {
        let mut merged = JsObject::new().with("allOf", vec![sole]).with("nullable", true);
        merged.extend(rest);
        return merged;
    }
    let values = sole.get("enum").and_then(JsValue::as_array).map(<[JsValue]>::to_vec);
    let mut merged = sole;
    merged.extend(rest);
    if let Some(mut values) = values.filter(|values| !values.contains(&JsValue::Null)) {
        values.push(JsValue::Null);
        merged.insert("enum", values);
    }
    merged.insert("nullable", true);
    merged
}

fn downgrade_bound(schema: &mut JsObject, exclusive: &str, bound: &str) {
    if let Some(limit) = schema.get(exclusive).and_then(JsValue::as_f64) {
        schema.insert(bound, limit);
        schema.insert(exclusive, true);
    }
}

/// `convertToOpenApi3Point0` of nestjs-zod.
pub(super) fn downgrade(schema: JsObject) -> JsObject {
    walk(schema, &mut |mut schema| {
        schema.remove("id");
        if let Some(JsValue::Array(options)) = schema.get("anyOf") {
            let Some(null) = options.iter().position(is_null_type) else { return schema };
            let mut options = options.clone();
            options.remove(null);
            schema.remove("anyOf");
            if options.len() == 1 {
                return merge_nullable(options.remove(0), schema);
            }
            return schema.with("anyOf", options).with("nullable", true);
        }
        if let Some(value) = schema.get("const").filter(|value| !value.is_undefined()).cloned() {
            schema.insert("enum", vec![value]);
            schema.remove("const");
        }
        schema.remove("propertyNames");
        downgrade_bound(&mut schema, "exclusiveMinimum", "minimum");
        downgrade_bound(&mut schema, "exclusiveMaximum", "maximum");
        schema
    })
}
