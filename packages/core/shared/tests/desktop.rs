mod support;

use backups_shared::connections_math::{ConnectionsProfile, connections};
use backups_shared::exclude::{ExcludeDialect, IncludeDialect, escape_exclude_path, literal_child_pattern};
use backups_shared::redaction::{PathRedactor, RedactionProfile, strip_credentials};
use backups_shared::repository_password::{is_valid_master_key, repository_password};
use backups_shared::restic::SeparatedArguments;
use js_compat::JsValue;
use support::{array, assert_json, fixture, number, optional_number, rows, text};

fn first_column(rows: &JsValue) -> Vec<&str> {
    array(rows).iter().map(|row| text(&array(row)[0])).collect()
}

fn assert_column(given: &[&str], expected: &JsValue, name: &str, actual: impl Fn(&str) -> String) {
    let expected = array(expected.get(name).unwrap());
    assert_eq!(given.len(), expected.len());
    for (given, expected) in given.iter().zip(expected) {
        assert_eq!(actual(given), text(expected), "{name} {given:?}");
    }
}

fn assert_connections(expected: &JsValue, profile: ConnectionsProfile) {
    let expressions = fixture("connections-math.json");
    let expected = array(expected.get("connections").unwrap());
    for ([expression, cores, ..], expected) in rows::<4>(&expressions).zip(expected) {
        let actual = connections(text(expression), number(cores) as u32, profile);
        assert_eq!(actual, optional_number(expected), "{expression:?}");
    }
}

fn assert_passwords(expected: &JsValue) {
    let vectors = fixture("passwords.json");
    for ([master_key, repository_id, _], expected) in rows(&vectors).zip(array(expected.get("passwords").unwrap())) {
        let master_key = text(master_key);
        let actual = is_valid_master_key(master_key).then(|| repository_password(master_key, text(repository_id)));
        assert_json(&actual.into(), expected, master_key);
    }
}

fn common(command: &[&str]) -> SeparatedArguments {
    SeparatedArguments::new(command).option("--option", "rest.connections=4").option("--cache-dir", "/cache")
}

#[test]
fn dot_net() {
    let expected = fixture("dot-net.json");
    assert_connections(&expected, ConnectionsProfile::DotNet);
    assert_passwords(&expected);

    let excluded = fixture("exclude.json");
    let paths = first_column(&excluded);
    assert_column(&paths, &expected, "unixPatterns", |path| escape_exclude_path(path, ExcludeDialect::Linux).into());
    assert_column(&paths, &expected, "windowsPatterns", |path| {
        escape_exclude_path(path, ExcludeDialect::Windows).into()
    });
    assert_column(&paths, &expected, "literalPatterns", |name| literal_child_pattern(name, IncludeDialect::DotNet));

    let redaction = fixture("redaction.json");
    let key = hex::decode(text(redaction.get("key").unwrap())).unwrap();
    let redactor = PathRedactor::new(&key, RedactionProfile::Linux);
    let lines = first_column(redaction.get("lines").unwrap());
    assert_column(&paths, &expected, "opaque", |path| redactor.opaque_placeholder(path));
    assert_column(&lines, &expected, "withoutCredentials", strip_credentials);
    for (line, expected) in lines.iter().zip(array(expected.get("redacted").unwrap())) {
        let expected = expected.as_str().map_or_else(|| redactor.redact_text(line), str::to_owned);
        assert_eq!(redactor.redact_line(line), expected, "{line:?}");
    }

    let backup = common(&["backup"])
        .option("--host", "h")
        .option("--group-by", "host")
        .flag("--exclude-caches")
        .repeated("--tag", ["a", "b"])
        .repeated("--exclude", ["*.tmp"])
        .optional("--pack-size", Some(16))
        .optional("--walk-concurrency", None::<u32>)
        .optional("--read-concurrency", Some(2))
        .positional(["/a", "-b"]);
    let actual: Vec<JsValue> = vec![
        SeparatedArguments::new(&["version"]).build().into(),
        common(&["cat", "config"]).build().into(),
        backup.build().into(),
        SeparatedArguments::new(&["key", "remove"]).positional(["abc"]).build().into(),
    ];
    assert_json(&actual.into(), expected.get("commands").unwrap(), "commands");
}

#[test]
fn mac_os() {
    let expected = fixture("swift.json");
    assert_connections(&expected, ConnectionsProfile::MacOs);
    assert_passwords(&expected);

    let excluded = fixture("exclude.json");
    let paths = first_column(&excluded);
    assert_column(&paths, &expected, "patterns", |path| escape_exclude_path(path, ExcludeDialect::MacOs).into());
    assert_column(&paths, &expected, "literalPatterns", |name| literal_child_pattern(name, IncludeDialect::MacOs));

    let backup = common(&["backup"])
        .option("--host", "h")
        .option("--group-by", "host")
        .flag("--exclude-caches")
        .flag("--exclude-cloud-files")
        .repeated("--tag", ["a", "b"])
        .repeated("--exclude", ["*.tmp"])
        .optional("--pack-size", Some(16))
        .optional("--read-concurrency", Some(2))
        .positional(["/a", "-b"]);
    let actual: Vec<JsValue> = vec![
        SeparatedArguments::new(&["version"]).build().into(),
        common(&["cat", "config"]).build().into(),
        backup.build().into(),
        common(&["key", "remove"]).positional(["abc"]).build().into(),
    ];
    assert_json(&actual.into(), expected.get("commands").unwrap(), "commands");
}
