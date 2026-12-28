use std::path::PathBuf;

use serde_json::Value;
use sha2::{Digest, Sha256};

pub fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

pub fn digest(value: &str) -> String {
    hex::encode(&Sha256::digest(value)[..8])
}

pub fn cases(name: &str, override_variable: &str) -> Vec<Value> {
    let path = std::env::var_os(override_variable).map_or_else(|| fixture(name), PathBuf::from);
    let content = std::fs::read_to_string(path).unwrap();
    content.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
}

pub fn text(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}

pub fn optional_text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

pub fn report(failures: &[String], total: usize) {
    assert!(total > 0);
    assert!(
        failures.is_empty(),
        "{} of {total} differ, first ones:\n{}",
        failures.len(),
        failures[..failures.len().min(5)].join("\n")
    );
}
