use component::{Ctx, Error, js_function};
use db::{PostgresOptions, Row};
use js_compat::JsValue;

use crate::env::Env;
use crate::utils::js::to_number;

const UNIQUE_VIOLATION: &str = "23505";

pub fn postgres_options(ctx: &Ctx) -> PostgresOptions {
    let env = Env::new(ctx);
    PostgresOptions {
        host: env.postgres_host(),
        port: env.postgres_port() as u16,
        username: env.postgres_username(),
        password: env.postgres_password(),
        database: env.postgres_database(),
        ..PostgresOptions::default()
    }
}

pub fn number_in(row: &Row, column: &str) -> f64 {
    to_number(row.get(column).unwrap_or(&JsValue::Undefined))
}

pub fn with_numbers(mut row: Row, columns: &[&str]) -> Row {
    for (name, value) in row.columns.iter().zip(&mut row.values) {
        if columns.contains(&name.as_str()) {
            *value = to_number(value).into();
        }
    }
    row
}

#[js_function]
pub fn is_unique_violation(error: &Error) -> bool {
    error.code() == Some(UNIQUE_VIOLATION)
}
