use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

use flate2::read::GzDecoder;
use js_compat::{JsObject, JsValue, json_parse};

pub fn lines(name: &str) -> impl Iterator<Item = String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name);
    BufReader::new(GzDecoder::new(File::open(path).unwrap())).lines().map(Result::unwrap)
}

/// The fixtures hold requests and responses as latin1.
pub fn bytes(text: &str) -> Vec<u8> {
    text.chars().map(|character| u8::try_from(character).unwrap()).collect()
}

pub fn document(package: &str) -> JsObject {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(package).join("openapi-specs.json");
    match json_parse(&std::fs::read_to_string(path).unwrap()).unwrap() {
        JsValue::Object(document) => document,
        other => panic!("{other:?} is not a document"),
    }
}
