mod support;

use db::{Migration, migrations};
use js_compat::JsValue;
use serde_json::{Value, json};
use support::{FixedEnv, digest, fixture, param, placement, text};

fn embedded(set: &str) -> &'static [Migration] {
    if set == "yucca-api" { migrations::YUCCA_API } else { migrations::ORCHESTRATOR }
}

#[test]
fn every_statement_is_the_one_the_typescript_migration_executes() {
    let vectors = fixture("migrations");
    let mut position = [0, 0];
    for vector in &vectors {
        let set = text(&vector[0]);
        let next = &mut position[usize::from(set == "orchestrator")];
        let migration = embedded(set)[*next];
        *next += 1;
        assert_eq!(migration.name, text(&vector[1]));
        for (step, expected) in [(migration.up, &vector[2]), (migration.down, &vector[3])] {
            let statements = step.statements(&*placement()).unwrap();
            let digests: Vec<_> = statements.iter().map(|statement| digest(&statement.sql)).collect();
            assert_eq!(json!(digests), *expected, "{}", migration.name);
        }
    }
    assert_eq!(position, [migrations::YUCCA_API.len(), migrations::ORCHESTRATOR.len()]);
    assert_eq!(position, [49, 10]);
}

#[test]
fn site_columns_depend_on_the_environment_like_the_typescript_migration() {
    let migration =
        migrations::YUCCA_API.iter().find(|migration| migration.name.ends_with("AddSettingsAndSiteColumns")).unwrap();
    let variable = |value: &Value| value.as_str().map_or(JsValue::Undefined, JsValue::from);
    for vector in fixture("placement") {
        let context = format!("{} {}", vector[0], vector[1]);
        match migration.up.statements(&FixedEnv(variable(&vector[0]), variable(&vector[1]))) {
            Err(error) => assert_eq!(vector[2]["error"], json!(error.to_string()), "{context}"),
            Ok(statements) => {
                let expected = support::list(&vector[2]["statements"]);
                assert_eq!(statements.len(), expected.len(), "{context}");
                for (statement, expected) in statements.iter().zip(expected) {
                    assert_eq!(statement.sql, text(&expected[0]), "{context}");
                    let params: Vec<_> =
                        support::list(&expected[1]).iter().map(|value| param(&json!(["text", value]))).collect();
                    assert_eq!(statement.params, params, "{context}");
                }
            }
        }
    }
}
