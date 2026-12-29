#![allow(clippy::disallowed_methods)]

use std::sync::Arc;
use std::time::{Duration, SystemTime};

use async_trait::async_trait;
use component::{AbortSignal, Clock, EnvSource, Interval};
use db::{Db, Migrator, Postgres, PostgresOptions, migrations};
use js_compat::{JsDate, JsValue};

struct System;

struct Ticks(Duration);

#[async_trait]
impl Interval for Ticks {
    async fn tick(&mut self) {
        tokio::time::sleep(self.0).await;
    }
}

#[async_trait]
impl Clock for System {
    fn now(&self) -> JsDate {
        let elapsed = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
        JsDate(i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
    }

    async fn sleep(&self, duration: Duration) {
        tokio::time::sleep(duration).await;
    }

    fn interval(&self, period: Duration) -> Box<dyn Interval> {
        Box::new(Ticks(period))
    }

    fn timeout_signal(&self, _: Duration) -> AbortSignal {
        AbortSignal::new()
    }
}

impl EnvSource for System {
    fn get(&self, name: &str) -> JsValue {
        std::env::var(name).map_or(JsValue::Undefined, JsValue::from)
    }
}

fn variable(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_owned())
}

#[tokio::main]
async fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [set, database, target] = arguments.as_slice() else {
        eprintln!("usage: migrate <yucca-api|orchestrator> <database> <latest|nothing|migration name>");
        std::process::exit(2);
    };
    let (migrations, table, lock_table) = match set.as_str() {
        "yucca-api" => (migrations::YUCCA_API, "kysely_migrations", "kysely_migrations_lock"),
        _ => (migrations::ORCHESTRATOR, "futo_backups_kysely_migrations", "futo_backups_kysely_migrations_lock"),
    };
    let postgres = Postgres::new(PostgresOptions {
        host: variable("POSTGRES_HOST", "localhost"),
        port: variable("POSTGRES_PORT", "25433").parse().unwrap_or(5432),
        password: variable("POSTGRES_PASSWORD", "postgres"),
        database: database.clone(),
        ..PostgresOptions::default()
    });
    let migrator = Migrator {
        db: Db::new(postgres.clone()),
        migrations,
        table,
        lock_table,
        allow_unordered: false,
        clock: Arc::new(System),
        env: Arc::new(System),
    };
    let report = match target.as_str() {
        "latest" => migrator.migrate_to_latest().await,
        "nothing" => migrator.migrate_to_nothing().await,
        name => migrator.migrate_to(name).await,
    };
    postgres.close().await;
    if let Some(error) = report.error {
        println!("{error}");
        std::process::exit(1);
    }
}
