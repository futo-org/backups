use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use flate2::read::GzDecoder;
use http_server::openapi::yaml;
use js_compat::{JsValue, json_parse};

#[test]
fn dumps_yaml_like_js_yaml() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/yaml.jsonl.gz");
    let path = std::env::var_os("YAML_CASES").map_or(fixture, PathBuf::from);
    let mut count = 0;
    let mut mismatches = Vec::new();
    for line in BufReader::new(GzDecoder::new(File::open(path).unwrap())).lines() {
        let case = json_parse(&line.unwrap()).unwrap();
        let [JsValue::String(input), JsValue::String(expected)] = case.as_array().unwrap() else { panic!("{case:?}") };
        let actual = yaml::dump(&json_parse(input).unwrap());
        count += 1;
        if actual != *expected {
            mismatches.push(format!("{input}\nexpected {expected:?}\nactual   {actual:?}"));
        }
    }
    assert!(
        mismatches.is_empty(),
        "{} of {count}\n{}",
        mismatches.len(),
        mismatches[..mismatches.len().min(12)].join("\n")
    );
    assert!(count > 800);
}
