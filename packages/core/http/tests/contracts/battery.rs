use std::path::Path;

use http_server::schema::*;
use js_compat::{JsObject, JsValue, stringify, utf16};

fn base() -> Schema {
    object([("a", string()), ("b", number().optional()), ("c", boolean().default(true))])
}

fn level() -> Schema {
    enumeration(["low", "mid", "high"])
}

fn upper() -> Schema {
    let change = |change: fn(&str) -> String| move |value: JsValue| value.as_str().map(change).into();
    codec(string(), string(), change(str::to_uppercase), change(str::to_lowercase))
}

fn field<'a>(value: &'a JsValue, key: &str) -> &'a str {
    value.get(key).and_then(JsValue::as_str).unwrap_or_default()
}

fn text_length(value: JsValue) -> JsValue {
    JsValue::from(value.as_str().map_or(0, utf16::len) as f64)
}

pub fn battery() -> Vec<(&'static str, Schema)> {
    vec![
        ("string", string()),
        ("stringBounds", string().min(2).max(4)),
        ("stringLength", string().length(3).error("three letters")),
        ("stringNonempty", string().nonempty()),
        ("stringAffixes", string().starts_with("ab").ends_with("yz").includes("-")),
        ("stringAbort", string().min(3).abort().regex("^[a-z]+$", "")),
        ("stringCases", string().trim().to_upper_case().max(5)),
        ("stringOptions", string().error("Name is required").min(1).error("Name is empty")),
        ("email", email()),
        ("emailMessage", email().error("Enter an email")),
        ("uuid", uuid()),
        ("guid", guid()),
        ("url", url()),
        ("httpUrl", http_url()),
        ("isoDate", iso_date()),
        ("isoDatetime", iso_datetime()),
        ("isoDatetimeOffset", iso_datetime_offset()),
        ("number", number()),
        ("numberBounds", number().gt(1).lt(10)),
        ("numberInclusive", number().min(-1).max(1.5)),
        ("numberMultiple", number().multiple_of(0.1)),
        ("integerMultiple", int().multiple_of(5)),
        ("numberInt", number().integer().positive()),
        ("int", int().nonnegative()),
        ("boolean", boolean()),
        ("null", null()),
        ("unknown", unknown()),
        ("any", any()),
        ("never", never()),
        ("date", date()),
        ("coerceString", coerce_string().min(1)),
        ("coerceNumber", coerce_number().integer().min(0).max(100)),
        ("coerceNumberDefault", coerce_number().default(5.0)),
        ("coerceBoolean", coerce_boolean()),
        ("stringbool", stringbool()),
        ("enumeration", level()),
        ("enumExclude", level().exclude(&["mid"])),
        ("enumExtract", level().extract(&["mid"])),
        ("enumMessage", enumeration(["a", "b"]).error("Pick a or b")),
        ("literal", literal("x")),
        ("literals", literals([JsValue::from("x"), JsValue::from(2.0), JsValue::from(true), JsValue::Null])),
        ("array", array(number()).min(1).max(3)),
        ("arrayLength", string().array().length(2)),
        ("arrayNonempty", array(string().optional()).nonempty()),
        ("object", base()),
        ("strictObject", base().strict()),
        ("looseObject", base().loose()),
        ("catchall", base().catchall(number())),
        ("pick", base().pick(&["a", "c"])),
        ("omit", base().omit(&["a"])),
        ("partial", base().partial()),
        ("partialKeys", base().partial_keys(&["a"])),
        ("extend", base().extend([("b", string()), ("d", null().optional())])),
        ("nested", object([("list", array(base())), ("one", base().nullable())])),
        ("record", record(string(), number())),
        ("recordKeys", record(string().regex("^[a-z]$", ""), number())),
        ("recordNumeric", record(number(), string())),
        ("recordEnum", record(level(), number())),
        ("union", union([string().min(2), number(), base()])),
        ("unionObjects", union([object([("a", string())]), object([("b", number())])])),
        ("unionTransform", union([string().transform(|value| JsObject::new().with("text", value).into()), number()])),
        (
            "discriminated",
            discriminated_union(
                "kind",
                [
                    object([("kind", literal("one")), ("a", string())]),
                    strict_object([("kind", enumeration(["two", "three"])), ("b", number())]),
                ],
            ),
        ),
        ("optional", string().optional()),
        ("nullable", string().min(2).nullable()),
        ("nullish", number().nullish()),
        ("default", string().min(3).default("ab")),
        ("prefault", string().trim().prefault(" ab ")),
        ("nonoptional", object([("a", string().optional().nonoptional())])),
        ("readonly", object([("a", string())]).readonly()),
        ("optionalDefault", object([("a", string().optional().default("x")), ("b", string().default("y").optional())])),
        ("transformPipe", string().transform(text_length).pipe(number().min(2))),
        ("refine", string().refine(|value| value.as_str() != Some("bad")).error("No bad")),
        (
            "refineChain",
            string()
                .min(2)
                .refine(|value| value.as_str() != Some("b"))
                .error("first")
                .abort()
                .refine(|value| value.as_str() != Some("b"))
                .error("second"),
        ),
        (
            "refinePath",
            object([("a", string()), ("b", string())])
                .refine(|value| field(value, "a") == field(value, "b"))
                .error("Must match")
                .error_path(["b"]),
        ),
        (
            "superRefine",
            object([("a", string().optional()), ("b", string().optional())]).super_refine(|value, refinement| {
                if field(value, "a").is_empty() {
                    refinement.add_issue("a is needed", ["a".into()]);
                }
                if field(value, "b").is_empty() {
                    refinement.add_issue("b is needed", []);
                }
            }),
        ),
        ("codec", upper()),
        (
            "codecNested",
            object([("code", upper()), ("list", array(upper()).optional()), ("other", upper().nullable())]),
        ),
        (
            "described",
            object([
                ("a", string().describe("An a").optional()),
                ("b", int().meta(JsObject::new().with("example", 3.0))),
            ])
            .meta(JsObject::new().with("id", "Described").with("title", "Titled")),
        ),
    ]
}

#[test]
fn json_schemas_equal_zod() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/json-schemas.jsonl");
    let expected = std::fs::read_to_string(path).unwrap();
    let schemas = battery();
    assert_eq!(expected.lines().count(), schemas.len());
    for ((name, schema), expected) in schemas.into_iter().zip(expected.lines()) {
        let convert = |io| schema.to_json_schema(io).map_or_else(|error| error.to_string().into(), JsValue::from);
        let actual = JsValue::Array(vec![name.into(), convert(Io::Input), convert(Io::Output)].into());
        assert_eq!(stringify(&actual).unwrap(), expected);
    }
}
