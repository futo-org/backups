use std::path::Path;

use http_server::schema::string;
use js_compat::{JsValue, json_parse};

#[test]
fn patterns_match_like_v8() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/patterns.jsonl");
    for line in std::fs::read_to_string(path).unwrap().lines() {
        let line = json_parse(line).unwrap();
        let [source, flags, cases] = line.as_array().unwrap() else { panic!("malformed line") };
        let (source, flags) = (source.as_str().unwrap(), flags.as_str().unwrap());
        let schema = string().regex(source, flags);
        for case in cases.as_array().unwrap() {
            let [text, expected] = case.as_array().unwrap() else { panic!("malformed case") };
            let is_match = JsValue::from(schema.parse(text.clone()).is_ok());
            assert_eq!(is_match, *expected, "/{source}/{flags} {text:?}");
        }
    }
}
