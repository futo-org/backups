use component::{FromJs, Maybe, Model, ToJs};
use js_compat::{JsValue, json_parse, stringify};

#[derive(Clone, Debug, PartialEq, Model)]
#[model(rename_all = "kebab-case")]
enum Kind {
    Single,
    FamilyPlan,
}

#[derive(Clone, Debug, Model)]
struct Account {
    id: String,
    #[model(undefined)]
    display_name: Option<String>,
    note: Option<String>,
    kind: Kind,
    limits: Vec<f64>,
}

#[derive(Clone, Debug, Model)]
struct Patch {
    name: Maybe<String>,
}

#[derive(Clone, Debug, Model)]
#[model(tag = "type", rename_all = "camelCase")]
enum Event {
    Opened { at: f64 },
    Closed { reason: Option<String> },
    Moved { object: String, rest: Vec<Option<f64>> },
}

#[derive(Clone, Debug, Model)]
struct Invoice {
    object: String,
    rest: JsValue,
    row: String,
    value: Option<String>,
    r#type: String,
}

fn cases(group: &str) -> Vec<(JsValue, String)> {
    let fixture = json_parse(include_str!("fixtures/model.json")).unwrap();
    let cases = fixture.as_object().and_then(|groups| groups.get(group)).and_then(JsValue::as_array).unwrap();
    let text = |case: &JsValue, name| case.as_object().unwrap().get(name).unwrap().as_str().unwrap().to_owned();
    assert!(!cases.is_empty());
    cases.iter().map(|case| (json_parse(&text(case, "input")).unwrap(), text(case, "output"))).collect()
}

fn round_trip<T: FromJs + ToJs>(input: JsValue) -> String {
    stringify(&T::from_js(input).unwrap().into_js()).unwrap()
}

#[test]
fn structs_encode_in_declared_order() {
    for (input, output) in cases("accounts") {
        assert_eq!(round_trip::<Account>(input), output);
    }
}

#[test]
fn field_names_do_not_clash_with_the_generated_code() {
    for (input, output) in cases("invoices") {
        assert_eq!(round_trip::<Invoice>(input), output);
    }
}

#[test]
fn tagged_enums_round_trip() {
    for (input, output) in cases("events") {
        assert_eq!(round_trip::<Event>(input), output);
    }
}

#[test]
fn three_state_fields_tell_absent_from_null() {
    for (input, output) in cases("patches") {
        let described = match Patch::from_js(input).unwrap().name.defined() {
            None => "keep".to_owned(),
            Some(None) => "clear".to_owned(),
            Some(Some(name)) => format!("set {name}"),
        };
        assert_eq!(described, output);
    }
}

#[test]
fn a_missing_required_field_is_an_error_outside_the_bridge() {
    let error = Account::from_js(json_parse("{\"id\":\"a\"}").unwrap()).unwrap_err();
    assert!(error.message().contains("Account"), "{}", error.message());
}
