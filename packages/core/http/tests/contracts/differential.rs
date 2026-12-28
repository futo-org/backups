use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::thread;

use flate2::read::GzDecoder;
use http_server::schema::{Schema, ZodError};
use js_compat::{JsDate, JsObject, JsValue, json_parse, stringify};

use super::battery::battery;
use super::{orchestration_dtos, yucca_dtos};

fn schemas() -> HashMap<String, Schema> {
    let dtos = [("yucca", &yucca_dtos::DTOS), ("orchestration", &orchestration_dtos::DTOS)];
    let dtos = dtos
        .into_iter()
        .flat_map(|(app, dtos)| dtos.iter().map(move |(name, dto)| (format!("{app}/{name}"), dto.schema().clone())));
    let battery = battery().into_iter().map(|(name, schema)| (format!("battery/{name}"), schema));
    dtos.chain(battery).collect()
}

fn revive(value: JsValue) -> JsValue {
    match value {
        JsValue::Array(items) => JsValue::Array(items.into_iter().map(revive).collect()),
        JsValue::Object(object) => {
            if object.contains_key("$undefined") {
                return JsValue::Undefined;
            }
            if let Some(number) = object.get("$number") {
                return JsValue::from(js_compat::to_number(number.as_str().unwrap()));
            }
            match object.get("$date") {
                Some(JsValue::Number(millis)) => JsDate(*millis as i64).into(),
                _ => object.into_entries().map(|(key, item)| (key, revive(item))).collect::<JsObject>().into(),
            }
        }
        value => value,
    }
}

fn tagged(value: &JsValue) -> JsValue {
    match value {
        JsValue::Undefined => JsObject::new().with("$undefined", true).into(),
        JsValue::Number(number) if !number.is_finite() => {
            JsObject::new().with("$number", js_compat::number_to_string(*number)).into()
        }
        JsValue::Date(date) => JsObject::new().with("$date", date.millis() as f64).into(),
        JsValue::Array(items) => JsValue::Array(items.iter().map(tagged).collect()),
        JsValue::Object(object) => object.iter().map(|(key, item)| (key, tagged(item))).collect::<JsObject>().into(),
        value => value.clone(),
    }
}

fn outcome(schema: &Schema, is_encode: bool, input: JsValue) -> JsValue {
    let result = if is_encode { schema.encode(input) } else { schema.parse(input) };
    JsValue::Array(match result {
        Ok(value) => vec![1.0.into(), tagged(&value)],
        Err(ZodError::Issues(issues)) => vec![0.0.into(), issues],
        Err(ZodError::Unidirectional) => vec![2.0.into(), "$ZodEncodeError".into()],
    })
}

fn compare(line: &str, schemas: &HashMap<String, Schema>) -> (usize, Vec<String>) {
    let parsed = json_parse(line).unwrap();
    assert_eq!(stringify(&parsed).as_deref(), Some(line));
    let [name, cases] = parsed.as_array().unwrap() else { panic!("malformed line") };
    let (name, cases) = (name.as_str().unwrap(), cases.as_array().unwrap());
    let schema = schemas.get(name).unwrap_or_else(|| panic!("no schema named {name}"));
    let mut mismatches = Vec::new();
    for case in cases {
        let [mode, input, expected] = case.as_array().unwrap() else { panic!("malformed case") };
        let is_encode = mode.as_f64() == Some(1.0);
        let actual = stringify(&outcome(schema, is_encode, revive(input.clone())));
        let expected = stringify(expected);
        if actual != expected {
            let input = stringify(input).unwrap();
            mismatches
                .push(format!("{name} encode={is_encode} {input}\n  actual   {actual:?}\n  expected {expected:?}"));
        }
    }
    (cases.len(), mismatches)
}

#[test]
fn schemas_answer_like_zod() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/schema-cases.jsonl.gz");
    let path = std::env::var_os("SCHEMA_CASES").map_or(fixture, PathBuf::from);
    let lines: Vec<String> =
        BufReader::new(GzDecoder::new(File::open(path).unwrap())).lines().map(Result::unwrap).collect();
    let schemas = schemas();
    let workers = thread::available_parallelism().map_or(1, usize::from);
    let results: Vec<(usize, Vec<String>)> = thread::scope(|scope| {
        let workers: Vec<_> = lines
            .chunks(lines.len().div_ceil(workers))
            .map(|chunk| scope.spawn(|| chunk.iter().map(|line| compare(line, &schemas)).collect::<Vec<_>>()))
            .collect();
        workers.into_iter().flat_map(|worker| worker.join().unwrap()).collect()
    });
    let count: usize = results.iter().map(|(count, _)| count).sum();
    let mismatches: Vec<_> = results.into_iter().flat_map(|(_, mismatches)| mismatches).collect();
    println!("{} schemas, {count} cases, {} mismatches", lines.len(), mismatches.len());
    assert!(mismatches.is_empty(), "{}", mismatches[..mismatches.len().min(12)].join("\n"));
    assert_eq!(lines.len(), schemas.len());
}
