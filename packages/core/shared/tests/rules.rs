mod support;

use backups_shared::connections::{
    CONNECTION_TYPES, billable_bytes, connection_type_flag, connection_type_info, is_connection_type,
};
use backups_shared::connections_math::{
    ConnectionsProfile, connections, evaluate_connections_math, evaluate_connections_math_within,
    is_valid_connections_math,
};
use backups_shared::constants;
use backups_shared::exclude::{ExcludeDialect, escape_exclude_path};
use backups_shared::features::{
    FEATURE_FLAGS, FeatureOverride, TestingGroupScope, feature_flag_by_key, resolve_features, stages_granting,
    testing_group_grants,
};
use backups_shared::redaction::{PathRedactor, RedactionProfile};
use backups_shared::repository_password::repository_password;
use backups_shared::storage_grant::{
    StorageGrant, StorageGrantTemplate, StorageTerms, is_storage_upgrade, storage_grant_message,
};
use backups_shared::validation::{iso_datetime_to_date, single_line_text};
use js_compat::{JsDate, JsObject, JsValue};
use support::{array, assert_json, fixture, flag, number, optional_number, rows, text};

fn group(value: &JsValue) -> TestingGroupScope {
    TestingGroupScope {
        stage: value.get("stage").and_then(JsValue::as_str).map(str::to_owned),
        flags: array(value.get("flags").unwrap()).iter().map(|key| text(key).to_owned()).collect(),
    }
}

#[test]
fn features() {
    let vectors = fixture("features.json");
    let flags = array(vectors.get("flags").unwrap());
    assert_eq!(flags.len(), FEATURE_FLAGS.len());
    for (expected, flag) in flags.iter().zip(FEATURE_FLAGS) {
        let actual = JsObject::new()
            .with("key", flag.key)
            .with("default", flag.default)
            .with("stage", flag.stage.as_str())
            .with("description", flag.description)
            .with("since", flag.since);
        assert_json(&actual.into(), expected, flag.key);
    }
    for [stage, expected] in rows(vectors.get("stages").unwrap()) {
        assert_json(&stages_granting(text(stage)).to_vec().into(), expected, text(stage));
    }
    for [scope, key, expected] in rows(vectors.get("grants").unwrap()) {
        let definition = feature_flag_by_key(text(key)).unwrap();
        assert_eq!(testing_group_grants(&group(scope), definition), flag(expected), "{scope:?} {key:?}");
    }
    for [overrides, groups, expected] in rows(vectors.get("resolved").unwrap()) {
        let overrides: Vec<_> = array(overrides)
            .iter()
            .map(|given| FeatureOverride {
                flag: text(given.get("flag").unwrap()),
                value: flag(given.get("value").unwrap()),
            })
            .collect();
        let groups: Vec<_> = array(groups).iter().map(group).collect();
        assert_json(&resolve_features(&overrides, &groups).into(), expected, &format!("{overrides:?} {groups:?}"));
    }
}

#[test]
fn connection_types() {
    let vectors = fixture("connections.json");
    assert_json(&CONNECTION_TYPES.to_vec().into(), vectors.get("types").unwrap(), "types");
    for [name, known, flag_key, info] in rows(vectors.get("known").unwrap()) {
        let name = text(name);
        assert_eq!(is_connection_type(name), flag(known), "{name}");
        assert_json(&connection_type_flag(name).into(), flag_key, name);
        let actual = connection_type_info(name).map(|info| {
            JsObject::new()
                .with("meters", info.meters.iter().map(|tier| tier.as_str()).collect::<Vec<_>>())
                .with("reportsActivity", info.reports_activity)
                .with("minObjectSizeBytes", info.min_object_size_bytes)
        });
        assert_json(&actual.into(), info, name);
    }
    for [name, size, count, expected] in rows(vectors.get("billable").unwrap()) {
        let actual = billable_bytes(text(name), number(size), number(count));
        assert_eq!(actual, number(expected), "{name:?} {size:?} {count:?}");
    }
}

fn date(value: &JsValue, key: &str) -> Option<JsDate> {
    optional_number(value.get(key).unwrap()).map(|millis| JsDate(millis as i64))
}

#[test]
fn storage_grants() {
    let vectors = fixture("storage-grant.json");
    let messages = ["messages", "credits"].into_iter().flat_map(|name| rows(vectors.get(name).unwrap()));
    for [template, grant, family_member, expected] in messages {
        let template = match text(template) {
            "generic" => StorageGrantTemplate::Generic,
            _ => StorageGrantTemplate::ThankYou,
        };
        let given = StorageGrant {
            is_credit: grant.get("isCredit").is_some_and(flag),
            free_gigabytes: optional_number(grant.get("freeGigabytes").unwrap()),
            requires_subscription: flag(grant.get("requiresSubscription").unwrap()),
            keep_minimum: flag(grant.get("keepMinimum").unwrap()),
            ends_at: date(grant, "endsAt"),
        };
        let message = storage_grant_message(template, &given, flag(family_member));
        let actual = JsObject::new()
            .with("subject", message.subject)
            .with("intro", message.intro)
            .with("allowance", message.allowance)
            .with("terms", message.terms)
            .with("expires", message.expires)
            .with("familyNotice", message.family_notice)
            .with("note", message.note);
        assert_json(&actual.into(), expected, &format!("{given:?}"));
    }
    let terms = |value: &JsValue| StorageTerms {
        free_gigabytes: optional_number(value.get("freeGigabytes").unwrap()),
        requires_subscription: value.get("requiresSubscription").unwrap().as_bool(),
        keep_minimum: value.get("keepMinimum").unwrap().as_bool(),
        ends_at: date(value, "endsAt"),
    };
    for [current, next, expected] in rows(vectors.get("upgrades").unwrap()) {
        assert_eq!(is_storage_upgrade(&terms(current), &terms(next)), flag(expected), "{current:?} {next:?}");
    }
}

#[test]
fn validation() {
    let vectors = fixture("validation.json");
    for [given, expected] in rows(vectors.get("dates").unwrap()) {
        let actual = iso_datetime_to_date(text(given)).map(|date| date.millis() as f64);
        assert_eq!(actual, optional_number(expected), "{given:?}");
    }
    for [given, expected] in rows(vectors.get("lines").unwrap()) {
        let actual = match single_line_text(text(given)) {
            Ok(line) => JsObject::new().with("ok", line),
            Err(message) => JsObject::new().with("message", message),
        };
        assert_json(&actual.into(), expected, text(given));
    }
}

#[test]
fn connections_math() {
    for [expression, cores, expected, is_negative_zero] in rows(&fixture("connections-math.json")) {
        let expression = text(expression);
        let actual = evaluate_connections_math(expression, number(cores));
        assert_eq!(is_valid_connections_math(expression), evaluate_connections_math(expression, 1.0).is_ok());
        match (&actual, expected) {
            (Ok(value), JsValue::Number(expected)) => {
                let expected = if flag(is_negative_zero) { -0.0 } else { *expected };
                assert_eq!(value.to_bits(), expected.to_bits(), "{expression}");
            }
            (Err(error), JsValue::String(expected)) => assert_eq!(error.to_string(), *expected, "{expression}"),
            _ => panic!("{expression}: {actual:?} instead of {expected:?}"),
        }
    }
}

#[test]
fn connections_math_nesting() {
    let nested = |depth: usize| format!("{}1{}", "(".repeat(depth), ")".repeat(depth));
    assert_eq!(evaluate_connections_math(&nested(3000), 1.0).unwrap(), 1.0);
    let error = evaluate_connections_math(&nested(1_000_000), 1.0).unwrap_err();
    assert_eq!(error.to_string(), "RangeError: Maximum call stack size exceeded");
    assert!(evaluate_connections_math_within(&nested(3), 1.0, 2).is_err());
    assert_eq!(connections(&nested(1_000_000), 4, ConnectionsProfile::DotNet), None);
    assert_eq!(connections(&nested(3), 4, ConnectionsProfile::MacOs), Some(4.0));
}

#[test]
fn repository_passwords() {
    for [master_key, repository_id, expected] in rows(&fixture("passwords.json")) {
        assert_eq!(repository_password(text(master_key), text(repository_id)), text(expected), "{master_key:?}");
    }
}

#[test]
fn exclude_escaping() {
    for [path, expected] in rows(&fixture("exclude.json")) {
        assert_eq!(escape_exclude_path(text(path), ExcludeDialect::ScopedGlob), text(expected));
    }
}

#[test]
fn redaction() {
    let vectors = fixture("redaction.json");
    let redactor = PathRedactor::new(&hex::decode(text(vectors.get("key").unwrap())).unwrap(), RedactionProfile::Sdk);
    for [line, expected] in rows(vectors.get("lines").unwrap()) {
        assert_eq!(redactor.redact_line(text(line)), text(expected), "{line:?}");
    }
}

#[test]
fn redaction_of_nested_values_fits_a_small_stack() {
    const DEPTH: usize = 1000;
    let nested = |value: &str| format!("{}{value}{}", "{\"item\":[".repeat(DEPTH / 2), "]}".repeat(DEPTH / 2));
    let line = nested("\"/a/b.jpg\"");
    let redactor = PathRedactor::new(b"key", RedactionProfile::Sdk);
    let expected = nested(&format!("\"{}\"", redactor.placeholder("/a/b.jpg")));
    let redact = move || redactor.redact_line(&line);
    let redacted = std::thread::Builder::new().stack_size(2 << 20).spawn(redact).unwrap().join().unwrap();
    assert_eq!(redacted, expected);
}

#[test]
fn constants() {
    let actual = JsObject::new()
        .with("SECONDS_PER_DAY", constants::SECONDS_PER_DAY as f64)
        .with("MS_PER_DAY", constants::MS_PER_DAY as f64)
        .with("FAMILY_REJOIN_WAIT_DAYS", constants::FAMILY_REJOIN_WAIT_DAYS as f64)
        .with("FAMILY_REJOIN_WAIT_MS", constants::FAMILY_REJOIN_WAIT_MS as f64);
    let expected = fixture("constants.json");
    assert_eq!(expected.as_object().unwrap().len(), actual.len());
    for (name, value) in actual.iter() {
        assert_eq!(expected.get(name), Some(value), "{name}");
    }
}
