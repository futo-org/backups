#![allow(clippy::disallowed_methods)]

use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;

use flate2::read::GzDecoder;
use js_compat::zlib::{Format, InflateError, Inflater};
use js_compat::{JsValue, base64, json_parse};

fn inflate(format: Format, input: &[u8], chunk: usize) -> Result<Vec<u8>, InflateError> {
    let mut inflater = Inflater::new(format, usize::MAX);
    input.chunks(chunk).try_for_each(|chunk| inflater.push(chunk))?;
    inflater.finish()
}

fn format(name: &str) -> Format {
    match name {
        "gzip" => Format::Gzip,
        "deflate" => Format::Zlib,
        "raw" => Format::RawDeflate,
        "br" => Format::Brotli,
        "zstd" => Format::Zstd { max_window: 27 },
        other => panic!("{other}"),
    }
}

/// brotli-decompressor checks the length of a block at another moment than the C library, so the number at the end of
/// this one code can differ.
fn comparable(code: &str) -> &str {
    code.strip_prefix("ERR__ERROR_FORMAT_BLOCK_LENGTH_").map_or(code, |_| "ERR__ERROR_FORMAT_BLOCK_LENGTH")
}

fn is_expected(outcome: &Result<Vec<u8>, InflateError>, expected: &JsValue) -> bool {
    let text = |key| expected.get(key).and_then(JsValue::as_str);
    match outcome {
        Ok(output) => Some(&*base64::encode(output)) == text("output"),
        Err(InflateError::TooLarge(_)) => false,
        Err(InflateError::Corrupt(corrupt)) => {
            let code = comparable(&corrupt.code);
            Some(&*corrupt.message) == text("error")
                && Some(code) == text("code").map(comparable)
                && (code != corrupt.code
                    || Some(f64::from(corrupt.errno)) == expected.get("errno").and_then(JsValue::as_f64))
        }
    }
}

/// `INFLATE_CASES` replaces the fixture with a larger one.
#[test]
fn damaged_input_fails_like_node_zlib() {
    let fixture = PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/inflate.jsonl.gz"));
    let path = std::env::var_os("INFLATE_CASES").map_or(fixture, PathBuf::from);
    let mut mismatches = Vec::new();
    for line in BufReader::new(GzDecoder::new(File::open(path).unwrap())).lines().map(Result::unwrap) {
        let case = json_parse(&line).unwrap();
        let text = |key| case.get(key).and_then(JsValue::as_str).unwrap();
        let input = base64::decode(text("input"));
        for (name, chunk) in [("whole", usize::MAX), ("parts", 7)] {
            let outcome = inflate(format(text("encoding")), &input, chunk);
            if !is_expected(&outcome, case.get(name).unwrap()) {
                mismatches.push(format!("{line}\n  {name}: {outcome:?}"));
            }
        }
    }
    let shown = &mismatches[..mismatches.len().min(10)];
    assert!(mismatches.is_empty(), "{} mismatches\n{}", mismatches.len(), shown.join("\n"));
}
