#![allow(clippy::disallowed_methods)]

//! `node tests/generate/fixtures.mjs` records the fixtures, and
//! `node tests/generate/fuzz.mjs <seed> <cases per function> [functions]` prints fresh vectors for
//! `cargo test -p js-compat --release --test vectors -- --ignored --nocapture`. Both need Node 26.15.1.
//! `cargo run --manifest-path tests/generate/collation-data/Cargo.toml -- <process.versions.icu> src/collation.postcard`
//! downloads ICU's collation data; run it when Node's ICU changes.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use js_compat::cron::{CronError, CronTime};
use js_compat::luxon::{DateTime, Units, duration_to_human};
use js_compat::qs::{QsCharset, parse_urlencoded_body};
use js_compat::urls::{JsUrl, UrlSearchParams};
use js_compat::{Civil, JsDate, JsError, JsValue, Zone, base64, cookie, countries, intl, numbers, uri, utf16};

fn show(value: &JsValue) -> String {
    match value {
        JsValue::Number(value) => show_number(*value),
        JsValue::Array(values) => format!("[{}]", values.iter().map(show).collect::<Vec<_>>().join(",")),
        JsValue::Object(object) => {
            let entries: Vec<_> =
                object.iter().map(|(key, value)| format!("{}:{}", show(&key.into()), show(value))).collect();
            format!("{{{}}}", entries.join(","))
        }
        value => js_compat::stringify(value).unwrap_or_default(),
    }
}

fn show_number(value: f64) -> String {
    if value == 0.0 && value.is_sign_negative() { "-0".to_owned() } else { js_compat::number_to_string(value) }
}

fn number(text: &str) -> f64 {
    text.parse().expect("number")
}

fn integer(text: &str) -> i64 {
    text.parse().expect("integer")
}

fn index(text: &str) -> usize {
    text.parse().expect("index")
}

fn date(text: &str) -> JsDate {
    JsDate(integer(text))
}

fn zone(name: &str) -> Zone {
    Zone::parse(name).expect("zone")
}

fn units(values: &[&str]) -> Units {
    let values: Vec<i64> = values.iter().map(|value| integer(value)).collect();
    Units {
        years: values[0],
        months: values[1],
        weeks: values[2],
        days: values[3],
        hours: values[4],
        minutes: values[5],
        seconds: values[6],
        milliseconds: values[7],
    }
}

fn url_parts(url: &JsUrl) -> String {
    [
        url.href(),
        &url.origin(),
        url.protocol(),
        url.username(),
        url.password(),
        url.host(),
        url.hostname(),
        url.port(),
        url.pathname(),
        url.search(),
        url.hash(),
    ]
    .join("\n")
}

fn optional(value: Option<&str>) -> String {
    value.unwrap_or("undefined").to_owned()
}

fn cron(error: &CronError) -> String {
    format!("Error: {}", error.message(&Zone::utc()))
}

fn fail(error: &JsError) -> String {
    error.to_string()
}

fn urlencoded(body: &str, charset: QsCharset) -> Result<String, String> {
    parse_urlencoded_body(body, charset)
        .map(|object| show(&object.into()))
        .map_err(|error| format!("Error: {} {}", error.status(), error.message()))
}

fn evaluate(function: &str, input: &[&str]) -> Result<String, String> {
    let text = input[0];
    Ok(match function {
        "json" => show(&js_compat::json_parse(text).map_err(|error| fail(&error))?),
        "jsonBody" => show(
            &js_compat::json_parse_body(text.strip_prefix('\u{feff}').unwrap_or(text)).map_err(|error| fail(&error))?,
        ),
        "stringify" => {
            js_compat::json_parse(text).ok().and_then(|value| js_compat::stringify(&value)).unwrap_or_default()
        }
        "stringifyPretty" => {
            js_compat::json_parse(text).ok().and_then(|value| js_compat::stringify_pretty(&value)).unwrap_or_default()
        }
        "urlencoded" => urlencoded(text, QsCharset::Utf8)?,
        "urlencodedLatin1" => urlencoded(&text.bytes().map(char::from).collect::<String>(), QsCharset::Latin1)?,
        "querystring" => show(&js_compat::querystring::parse_query(text).into()),
        "numberToString" => js_compat::number_to_string(number(text)),
        "toFixed" => numbers::to_fixed(number(text), input[1].parse().expect("digits")),
        "round" => show_number(numbers::round(number(text))),
        "decimalThousands" => show_number((numbers::log10(number(text)) / 3.0).floor()),
        "toNumber" => show_number(numbers::to_number(text)),
        "parseFloat" => show_number(numbers::parse_float(text)),
        "parseInt" => show_number(numbers::parse_int(text)),
        "parseIntDecimal" => show_number(numbers::parse_int_decimal(text)),
        "formatDecimal" => intl::format_decimal(number(text), index(input[1])),
        "toLocaleString" => intl::to_locale_string(number(text)),
        "formatCurrency" => intl::format_currency(number(text), input[1]).map_err(|error| fail(&error))?,
        "currencyDigits" => intl::currency_digits(text).map_err(|error| fail(&error))?.to_string(),
        "parseDate" => js_compat::parse_date(text, &zone(input[1])).map_or("NaN".to_owned(), |at| at.0.to_string()),
        "toIsoString" => date(text).to_iso_string(),
        "toUtcString" => date(text).to_utc_string(),
        "formatLong" => date(text).format_long(),
        "formatLongWithTime" => date(text).format_long_with_time(),
        "formatShortUtc" => date(text).format_short_utc(),
        "isValidIana" => Zone::is_valid_iana(text).to_string(),
        "isValidZone" => Zone::parse(text).is_some().to_string(),
        "zoneOffset" => zone(text).offset_at(date(input[1])).to_string(),
        "dateTimePlus" => DateTime::new(date(text), &zone(input[1])).plus(units(&input[2..])).to_iso(),
        "dateTimeMinus" => DateTime::new(date(text), &zone(input[1])).minus(units(&input[2..])).to_iso(),
        "dateTimeFromCivil" => {
            let fields = Civil {
                hour: integer(input[5]),
                minute: integer(input[6]),
                ..Civil::date(integer(input[2]), integer(input[3]), integer(input[4]))
            };
            DateTime::from_civil(fields, &zone(text), date(input[1])).to_iso()
        }
        "durationMillis" => units(input).to_millis().to_string(),
        "durationToHuman" => duration_to_human(integer(text)),
        "length" => utf16::len(text).to_string(),
        "slice" => utf16::slice(text, integer(input[1]), input[2].parse().ok()).into_owned(),
        "substring" => utf16::substring(text, index(input[1]), index(input[2])).into_owned(),
        "trim" => utf16::trim(text).to_owned(),
        "toUpperCase" => utf16::to_upper_case(text),
        "toLowerCase" => utf16::to_lower_case(text),
        "localeCompare" => (js_compat::locale_compare(text, input[1]) as i8).to_string(),
        "localeRegion" => optional(countries::locale_region(text).map_err(|error| fail(&error))?.as_deref()),
        "regionName" => optional(countries::region_name(text).map_err(|error| fail(&error))?),
        "encodeUriComponent" => uri::encode_uri_component(text),
        "decodeUriComponent" => uri::decode_uri_component(text).map_err(|error| fail(&error))?.into_owned(),
        "encodeUrl" => uri::encode_url(text),
        "url" => url_parts(&JsUrl::parse(text).map_err(|error| fail(&error))?),
        "urlJoin" => url_parts(&JsUrl::join(text, input[1]).map_err(|error| fail(&error))?),
        "urlSetSearchParam" => {
            let mut url = JsUrl::parse(text).map_err(|error| fail(&error))?;
            url.set_search_param(input[1], input[2]);
            url.to_string()
        }
        "urlSetParts" => {
            let mut url = JsUrl::parse(text).map_err(|error| fail(&error))?;
            url.set_username(input[1]);
            url.set_password(input[2]);
            url.set_pathname(input[3]);
            url.set_search(input[4]);
            url.to_string()
        }
        "urlSetHash" => {
            let mut url = JsUrl::parse(text).map_err(|error| fail(&error))?;
            url.set_hash(input[1]);
            url.to_string()
        }
        "localZone" => optional(js_compat::local_zone_name(text)),
        "cookies" => {
            let mut cookies: Vec<_> = cookie::parse(text).into_iter().collect();
            cookies.sort_unstable();
            let pairs = cookies.into_iter().map(|(name, value)| JsValue::from(vec![name, value])).collect();
            show(&JsValue::Array(pairs))
        }
        "searchParams" => {
            let params = UrlSearchParams::parse(text);
            let pairs = params.iter().map(|(key, value)| JsValue::from(vec![key, value])).collect();
            format!("{}\n{params}", show(&JsValue::Array(pairs)))
        }
        "base64Decode" | "base64UrlDecode" => {
            base64::decode(text).iter().map(|byte| format!("{byte:02x}")).collect::<String>()
        }
        "base64Encode" => base64::encode(from_hex(text)),
        "base64UrlEncode" => base64::encode_url(from_hex(text)),
        "cronParse" => CronTime::parse(text).map(|_| "valid".to_owned()).map_err(|error| cron(&error))?,
        "cronNext" => CronTime::parse(text)
            .and_then(|time| time.next_date_from(date(input[2]), &zone(input[1]), date(input[3])))
            .map(JsDate::to_iso_string)
            .map_err(|error| cron(&error))?,
        _ => panic!("no evaluator for {function}"),
    })
}

fn from_hex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).expect("hex")).collect()
}

fn check(name: &str, lines: impl BufRead) -> BTreeMap<String, (usize, usize)> {
    let mut counts = BTreeMap::<String, (usize, usize)>::new();
    for line in lines.split(b'\n') {
        let line: Vec<serde_json::Value> = serde_json::from_slice(&line.expect("line")).expect("vector");
        let function = line[0].as_str().expect("function");
        let input: Vec<&str> = line[1].as_array().expect("input").iter().filter_map(|value| value.as_str()).collect();
        let expected = match line.get(3) {
            Some(error) => Err(error.as_str().expect("error")),
            None => Ok(line[2].as_str().expect("result")),
        };
        let actual = evaluate(function, &input);
        let count = counts.entry(function.to_owned()).or_default();
        count.0 += 1;
        if actual.as_deref().map_err(String::as_str) != expected {
            count.1 += 1;
            if count.1 <= 12 {
                eprintln!("{name}: {function}({input:?})\n  node {expected:?}\n  rust {actual:?}");
            }
        }
    }
    counts
}

fn assert_all_match(counts: &BTreeMap<String, (usize, usize)>) {
    let total: usize = counts.values().map(|(total, _)| total).sum();
    let failed: Vec<_> = counts.iter().filter(|(_, (_, failed))| *failed > 0).collect();
    eprintln!("{total} vectors over {} functions", counts.len());
    assert!(failed.is_empty(), "mismatches: {failed:?}");
}

#[test]
fn matches_the_recorded_vectors() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut counts = BTreeMap::new();
    for entry in std::fs::read_dir(fixtures).expect("fixtures") {
        let path = entry.expect("entry").path();
        if path.extension().is_none_or(|extension| extension != "jsonl") {
            continue;
        }
        let mut text = Vec::new();
        std::fs::File::open(&path).and_then(|mut file| file.read_to_end(&mut text)).expect("fixture");
        for (function, (total, failed)) in check(&path.display().to_string(), text.trim_ascii_end()) {
            let count: &mut (usize, usize) = counts.entry(function).or_default();
            *count = (count.0 + total, count.1 + failed);
        }
    }
    assert_all_match(&counts);
}

#[test]
#[ignore = "reads vectors from standard input"]
fn matches_vectors_from_stdin() {
    let counts = check("stdin", BufReader::new(std::io::stdin().lock()));
    for (function, (total, failed)) in &counts {
        eprintln!("{function:20} {total:8} {failed:6}");
    }
    assert_all_match(&counts);
}
