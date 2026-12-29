mod support;

use db::{Columns, Sql, SqlParam, params};
use js_compat::JsDate;
use serde_json::{Value, json};
use support::{fixture, list, text};

const AT: JsDate = JsDate(1_767_323_045_123);

fn select(text: &str, build: impl FnOnce(&mut Sql) -> &mut Sql) -> Sql {
    let mut sql = Sql::new(text);
    build(&mut sql);
    sql
}

fn row(fill: impl FnOnce(&mut Columns)) -> Columns {
    let mut columns = Columns::default();
    fill(&mut columns);
    columns
}

fn build(name: &str) -> Sql {
    let undefined = None::<&str>;
    match name {
        "update" => {
            let mut sql = Sql::update("repositories", |set| {
                set.set("name", "n").set("worm", true).set("connectionId", SqlParam::Null);
            });
            sql.filter_eq("id", "r").push(" returning *");
            sql
        }
        "updateOmitsUndefined" => {
            let mut sql = Sql::update("repositories", |set| {
                set.set_defined("name", undefined).set_defined("worm", Some(false));
            });
            sql.filter_eq("id", "r");
            sql
        }
        "updateEmpty" => {
            let mut sql = Sql::update("repositories", |_| {});
            sql.filter_eq("id", "r");
            sql
        }
        "updateEmptyReturning" => {
            let mut sql = Sql::update("repositories", |set| {
                set.set_defined("name", undefined);
            });
            sql.push(" returning *");
            sql
        }
        "updateExpression" => {
            let mut sql = Sql::update("settings", |set| {
                set.set("updatedAt", AT).set_expression("attempts", r#""attempts" + 1"#).set("value", "v");
            });
            sql.filter_eq("scope", "s").filter().push(r#""updatedAt" < "#).bind(AT);
            sql
        }
        "insert" => {
            let mut sql = Sql::insert_into("users", |row| {
                row.set("sub", "s").set("name", SqlParam::Null).set("disabled", false).set("createdAt", AT);
            });
            sql.push(" returning *");
            sql
        }
        "insertOmitsUndefined" => Sql::insert_into("users", |row| {
            row.set("sub", "s").set_defined("name", undefined).set("email", "e");
        }),
        "insertEmptyRow" => Sql::insert_into("users", |_| {}),
        "insertNoRows" => Sql::insert_rows("users", vec![]),
        "insertRows" => Sql::insert_rows(
            "users",
            vec![
                row(|row| {
                    row.set("sub", "a").set("name", "x");
                }),
                row(|row| {
                    row.set("sub", "b").set("email", "e");
                }),
                row(|row| {
                    row.set("sub", "c").set_defined("name", undefined).set("email", SqlParam::Null);
                }),
            ],
        ),
        "insertRowsUndefinedEverywhere" => Sql::insert_rows(
            "users",
            ["a", "b"]
                .map(|sub| {
                    row(|row| {
                        row.set("sub", sub).set_defined("name", undefined);
                    })
                })
                .into(),
        ),
        "insertExpression" => Sql::insert_into("users", |row| {
            row.set("sub", "s").set_expression("createdAt", "now()").set("name", "n");
        }),
        "upsert" => {
            let mut sql = Sql::insert_into("settings", |row| {
                row.set("scope", "s").set("value", "v");
            });
            sql.push(r#" on conflict ("scope") do update set "#).assign(|set| {
                set.set("value", "v").set("updatedAt", AT);
            });
            sql.push(" returning *");
            sql
        }
        "upsertEmpty" => {
            let mut sql = Sql::insert_into("settings", |row| {
                row.set("scope", "s");
            });
            sql.push(r#" on conflict ("scope") do update set "#).assign(|set| {
                set.set_defined("value", undefined);
            });
            sql.push(" returning *");
            sql
        }
        "selectFiltered" => select(r#"select * from "users""#, |sql| {
            sql.filter_eq("sub", "s")
                .filter_in("id", ["a", "b", "c"])
                .push(r#" order by "createdAt" desc"#)
                .limit(21)
                .offset(40)
        }),
        "selectUnfiltered" => {
            select(r#"select * from "users""#, |sql| sql.push(r#" order by "createdAt" desc"#).limit(21))
        }
        "selectIn" => select(r#"select "id" from "users""#, |sql| sql.filter_in("id", ["a"])),
        "selectInEmpty" => select(r#"select "id" from "users""#, |sql| sql.filter_in("id", [undefined; 0])),
        "selectKeyset" => select(r#"select * from "users""#, |sql| {
            sql.filter()
                .push(r#""sub" like "#)
                .bind("%x%")
                .filter()
                .push(r#"("createdAt", "id") < (select "createdAt", "id" from "users" where "id" = "#)
                .bind("cursor")
                .push(r#") order by "createdAt" desc"#)
                .limit(3)
        }),
        "updateQualified" => {
            let mut sql = Sql::update("public.users", |set| {
                set.set("users.name", "n");
            });
            sql.filter_eq("users.id", "u");
            sql
        }
        "insertQualified" => Sql::insert_into("public.users", |row| {
            row.set("users.name", "n");
        }),
        "selectInQualified" => select(r#"select "id" from "users""#, |sql| sql.filter_in("public.users.id", ["a"])),
        "delete" => select(r#"delete from "users""#, |sql| sql.filter_in("id", ["a", "b"])),
        "identifier" => select(r#"select "id" from "#, |sql| sql.ident("we\"ird")),
        other => panic!("no builder for {other}"),
    }
}

fn describe(param: &SqlParam, expected: &Value) -> Value {
    match param {
        SqlParam::Null => json!(["null"]),
        SqlParam::Bool(value) => json!(["boolean", value.to_string()]),
        SqlParam::Timestamp(date) => json!(["date", date.millis()]),
        SqlParam::Text(value) | SqlParam::Json(value) => json!([expected[0], value]),
        SqlParam::Array(values) => json!(["array", values]),
        SqlParam::Number(value) => json!(["number", js_compat::number_to_string(*value)]),
    }
}

#[test]
fn builders_emit_the_text_and_parameters_kysely_compiles() {
    let vectors = fixture("sql");
    for vector in &vectors {
        let name = text(&vector[0]);
        let sql = build(name);
        assert_eq!(sql.text(), text(&vector[1]), "{name}");
        let expected = list(&vector[2]);
        let actual: Vec<_> = sql.params().iter().zip(expected).map(|(param, value)| describe(param, value)).collect();
        assert_eq!((sql.params().len(), actual.as_slice()), (expected.len(), expected), "{name}");
    }
    assert_eq!(vectors.len(), 24);
}

#[test]
fn a_column_set_twice_keeps_its_place_and_its_last_value() {
    let sql = Sql::update("t", |set| {
        set.set("a", 1).set("b", 2).set("a", 3);
    });
    assert_eq!(sql.text(), r#"update "t" set "a" = $1, "b" = $2"#);
    assert_eq!(sql.params(), params![3, 2]);
}

#[test]
fn an_undefined_parameter_is_the_error_postgres_js_throws() {
    let error = SqlParam::required(None::<&str>).unwrap_err();
    assert_eq!(error.to_string(), "Error: UNDEFINED_VALUE: Undefined values are not allowed");
    assert_eq!(error.code(), Some("UNDEFINED_VALUE"));
}
