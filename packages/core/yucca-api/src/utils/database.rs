use component::{Ctx, Error, js_function};
use db::PostgresOptions;

use crate::env::Env;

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

#[js_function]
pub fn is_unique_violation(error: &Error) -> bool {
    error.code() == Some(UNIQUE_VIOLATION)
}

pub fn containing(text: &str) -> String {
    let mut pattern = String::with_capacity(text.len() + 2);
    pattern.push('%');
    for character in text.chars() {
        if matches!(character, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(character);
    }
    pattern.push('%');
    pattern
}
