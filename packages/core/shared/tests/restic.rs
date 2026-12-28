mod support;

use backups_shared::restic::{
    JsonLines, Operation, OutputFormat, RepairTarget, ResticCommand, ResticExitCode, ResticFeatures, SearchKind,
    StatsMode,
};
use component::Error;
use js_compat::{JsDate, JsObject, JsValue};
use support::{array, assert_json, describe_error, digest, fixture, json, number, rows, text};

fn texts(value: Option<&JsValue>) -> Vec<String> {
    value.map(array).unwrap_or_default().iter().map(|item| text(item).to_owned()).collect()
}

fn operation(name: &str, tail: &JsValue) -> Operation {
    let one = |key: &str| tail.get(key).and_then(JsValue::as_str).map(str::to_owned);
    let many = |key: &str| texts(tail.get(key));
    let snapshots = many("snapshots");
    match name {
        "backup" => Operation::Backup { files: many("files") },
        "cat" => Operation::Cat { target: one("target"), id: one("id") },
        "check" => Operation::Check { snapshots },
        "copy" => Operation::Copy { snapshots },
        "diff" => {
            Operation::Diff { compare: many("compare").try_into().ok().map(|[left, right]: [String; 2]| (left, right)) }
        }
        "dump" => Operation::Dump { snapshot: one("snapshot"), file: one("file"), target: one("target") },
        "find" => Operation::Find {
            search: match one("search").as_deref() {
                Some("blob") => SearchKind::Blob,
                Some("tree") => SearchKind::Tree,
                _ => SearchKind::Object,
            },
            matches: many("matches"),
        },
        "forget" => Operation::Forget { snapshots },
        "init" => Operation::Init,
        "keyAdd" => Operation::KeyAdd { new_password_file: one("newPasswordFile") },
        "keyAddWithoutPassword" => Operation::KeyAddWithoutPassword,
        "keyList" => Operation::KeyList,
        "keyRemove" => Operation::KeyRemove { key_id: one("keyId") },
        "list" => Operation::List { kind: one("kind") },
        "ls" => Operation::Ls { snapshot: one("snapshot"), directories: many("directories") },
        "migrate" => Operation::Migrate { migration: one("migration") },
        "mount" => Operation::Mount { mountpoint: one("mountpoint") },
        "prune" => Operation::Prune,
        "recover" => Operation::Recover,
        "repair" => Operation::Repair {
            target: match one("target").as_deref() {
                Some("index") => Some(RepairTarget::Index),
                Some(_) => Some(RepairTarget::Snapshots),
                None => tail.get("target").map(|packs| RepairTarget::Packs(texts(Some(packs)))),
            },
        },
        "restore" => Operation::Restore { snapshot: one("snapshot") },
        "rewrite" => Operation::Rewrite { snapshots },
        "snapshots" => Operation::Snapshots { snapshots },
        "stats" => Operation::Stats {
            mode: match one("mode").as_deref() {
                Some("FilesByContents") => StatsMode::FilesByContents,
                Some("BlobsPerFile") => StatsMode::BlobsPerFile,
                Some("RawData") => StatsMode::RawData,
                _ => StatsMode::RestoreSize,
            },
            snapshots,
        },
        "tag" => Operation::Tag { snapshots },
        "unlock" if tail.get("version").is_some() => Operation::Version,
        "unlock" => Operation::Unlock,
        other => panic!("unknown operation {other}"),
    }
}

fn decode(value: &JsValue) -> JsValue {
    if value.get("$undefined").is_some() {
        return JsValue::Undefined;
    }
    if let Some(number) = value.get("$number") {
        return JsValue::Number(match text(number) {
            "NaN" => f64::NAN,
            "Infinity" => f64::INFINITY,
            _ => f64::NEG_INFINITY,
        });
    }
    value.get("$date").map_or_else(|| value.clone(), |millis| JsDate(number(millis) as i64).into())
}

fn configured(command: ResticCommand, settings: &[JsValue]) -> ResticCommand {
    let value = settings.get(1).map(text).unwrap_or_default();
    match text(&settings[0]) {
        "password" => command.password(value),
        "passwordFile" => command.password_file(value),
        "passwordCommand" => command.password_command(value),
        "insecureNoPassword" => command.insecure_no_password(),
        "repository" => command.repository(value),
        "repositoryFile" => command.repository_file(value),
        other => panic!("unknown method {other}"),
    }
}

fn format_name(format: OutputFormat) -> &'static str {
    match format {
        OutputFormat::None => "none",
        OutputFormat::String => "string",
        OutputFormat::Binary => "binary",
        OutputFormat::Json => "json",
        OutputFormat::JsonLines => "jsonlines",
        OutputFormat::JsonLinesNoLog => "jsonlines-no-log",
    }
}

fn error_row(error: &Error) -> JsValue {
    let shown = error.to_string();
    let shown = if shown.encode_utf16().count() > 120 { digest(&shown) } else { shown };
    vec![error.class().to_owned(), shown].into()
}

#[test]
fn arguments() {
    for [name, tail, calls, secret, location, expected, expected_error] in rows(&fixture("restic-arguments.json")) {
        let mut command = ResticCommand::new(operation(text(name), tail));
        for call in array(calls) {
            let key = text(call.get("key").unwrap());
            command = match call.get("values") {
                Some(values) => command.append(key, array(values).iter().map(decode)),
                None => command.set(key, decode(call.get("value").unwrap())),
            };
        }
        for settings in [secret, location].into_iter().filter_map(JsValue::as_array) {
            command = configured(command, settings);
        }
        let context = format!("{name:?} {} {}", json(tail), json(calls));
        match command.validate() {
            Ok(()) => {
                let environment: JsObject = command.environment("/usr/bin", "/home/ann").into_iter().collect();
                let actual: Vec<JsValue> = vec![
                    command.arguments().into(),
                    environment.into(),
                    format_name(command.operation().format()).into(),
                ];
                assert_json(&actual.into(), expected, &context);
            }
            Err(error) => assert_json(&error_row(&error), expected_error, &context),
        }
    }
}

fn child_mut<'a>(parent: &'a mut JsValue, key: &JsValue) -> Option<&'a mut JsValue> {
    match parent {
        JsValue::Array(items) => items.get_mut(text(key).parse::<usize>().ok()?),
        JsValue::Object(object) => object.get_mut(text(key)),
        _ => None,
    }
}

fn mutated(sample: &JsValue, edits: &JsValue) -> JsValue {
    let mut root = JsValue::from(JsObject::new().with("value", sample.clone()));
    for [path, replacement] in rows(edits) {
        let (key, ancestors) = array(path).split_last().unwrap();
        let Some(parent) = ancestors.iter().try_fold(&mut root, |at, key| child_mut(at, key)) else {
            continue;
        };
        if replacement.as_str() != Some("$delete") {
            match parent {
                JsValue::Object(object) => {
                    object.insert(text(key), replacement.clone());
                }
                parent => {
                    if let Some(item) = child_mut(parent, key) {
                        *item = replacement.clone();
                    }
                }
            }
        } else if let JsValue::Object(object) = parent {
            object.remove(text(key));
        }
    }
    root.get("value").cloned().unwrap_or_default()
}

#[test]
fn messages() {
    let vectors = fixture("restic-messages.json");
    let samples: Vec<_> = rows(vectors.get("samples").unwrap())
        .map(|[name, tail, sample]| (ResticCommand::new(operation(text(name), tail)), sample))
        .collect();
    let parsed = |index: usize, message: JsValue| match samples[index].0.parse(message) {
        Ok(message) => json(&message),
        Err(error) => error.to_string(),
    };
    for (index, expected) in array(vectors.get("plain").unwrap()).iter().enumerate() {
        assert_eq!(parsed(index, samples[index].1.clone()), text(expected));
    }
    for [index, edits, expected] in rows(vectors.get("cases").unwrap()) {
        let index = number(index) as usize;
        let message = mutated(samples[index].1, edits);
        let actual = parsed(index, message.clone());
        assert_eq!(digest(&actual), text(expected), "{} became {actual}", json(&message));
    }
}

fn error_columns(error: &Error) -> [JsValue; 2] {
    [describe_error(error).into(), error.fields().get("error").cloned().unwrap_or(JsValue::Null)]
}

#[test]
fn exits() {
    let vectors = fixture("restic-exits.json");
    for [code, stderr, expected] in rows(vectors.get("exits").unwrap()) {
        let result = ResticExitCode::from(Some(number(code) as i32)).into_result(text(stderr));
        let actual = result.err().map(|error| error_columns(&error).to_vec());
        assert_json(&actual.into(), expected, &json(code));
    }
    for [stderr, described, lines] in rows(vectors.get("parsed").unwrap()) {
        let error = ResticExitCode::CommandFailed.into_result(text(stderr)).unwrap_err();
        let [actual, actual_lines] = error_columns(&error);
        assert_json(&actual, described, text(stderr));
        assert_json(&actual_lines, lines, text(stderr));
    }
}

fn run(command: &ResticCommand, chunks: &[JsValue]) -> JsObject {
    let mut events = Vec::new();
    let mut outcome = Ok(JsValue::Undefined);
    let format = command.operation().format();
    if matches!(format, OutputFormat::JsonLines | OutputFormat::JsonLinesNoLog) {
        let mut reader = JsonLines::default();
        let mut lines: Vec<String> = chunks.iter().flat_map(|chunk| reader.push(text(chunk).as_bytes())).collect();
        lines.extend(reader.finish());
        for line in lines {
            match command.parse_line(&line) {
                Ok(message) => events.extend(message),
                Err(error) => {
                    outcome = Err(error);
                    break;
                }
            }
        }
        outcome = outcome.map(|_| match format {
            OutputFormat::JsonLines => events.clone().into(),
            _ => events.last().cloned().unwrap_or(JsValue::Array(vec![].into())),
        });
    } else {
        outcome = command.parse_output(&chunks.iter().map(text).collect::<String>());
    }
    let run = JsObject::new().with("events", events);
    match outcome {
        Ok(value) => run.with("value", value),
        Err(error) => run.with("error", describe_error(&error)),
    }
}

#[test]
fn output() {
    for [name, tail, chunks, expected] in rows(&fixture("restic-output.json")) {
        let command = ResticCommand::new(operation(text(name), tail));
        assert_json(&run(&command, array(chunks)).into(), expected, &json(chunks));
    }
}

#[test]
fn versions() {
    for [version, expected] in rows(&fixture("restic-versions.json")) {
        let features = ResticFeatures::from_version(text(version));
        let actual = JsObject::new()
            .with("walkConcurrency", features.walk_concurrency)
            .with("iexcludeScopedGlob", features.iexclude_scoped_glob);
        assert_json(&actual.into(), expected, text(version));
    }
}
