#![allow(clippy::disallowed_methods)]

mod support;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use component::{Error, Result};
use db::{
    Database, Db, Direction, Lock, MigrationStatus, Migrator, Notice, Observer, Postgres, PostgresOptions, QueryEvent,
    SqlParam, migrations, params,
};
use js_compat::{JsDate, JsValue, number_to_string};
use serde_json::{Value, json};
use support::{FixedClock, digest, fixture, list, param, placement, tag, text};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Semaphore, oneshot};

type Log = Arc<Mutex<Vec<Value>>>;

struct Recorder {
    pool: &'static str,
    log: Log,
}

impl Recorder {
    fn record(&self, event: &QueryEvent<'_>) {
        let params: Vec<_> = event.params.iter().map(written).collect();
        self.log.lock().unwrap().push(json!([self.pool, event.sql, params]));
    }
}

impl Observer for Recorder {
    fn query_failed(&self, event: &QueryEvent<'_>, _: &Error) {
        self.record(event);
    }

    fn query_succeeded(&self, event: &QueryEvent<'_>) {
        self.record(event);
    }

    fn notice(&self, _: &Notice) {}
}

fn written(param: &SqlParam) -> String {
    match param {
        SqlParam::Null => "null".to_owned(),
        SqlParam::Text(text) | SqlParam::Json(text) => text.clone(),
        SqlParam::Array(values) => values.join(","),
        SqlParam::Number(value) => number_to_string(*value),
        SqlParam::Bool(value) => value.to_string(),
        SqlParam::Timestamp(date) => date.to_iso_string(),
    }
}

fn variable(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_owned())
}

fn options(pool: &'static str, log: &Log) -> PostgresOptions {
    PostgresOptions {
        host: variable("POSTGRES_HOST", "localhost"),
        port: variable("POSTGRES_PORT", "5432").parse().unwrap(),
        username: variable("POSTGRES_USERNAME", "postgres"),
        password: variable("POSTGRES_PASSWORD", "postgres"),
        database: "postgres".to_owned(),
        observer: Arc::new(Recorder { pool, log: log.clone() }),
        ..PostgresOptions::default()
    }
}

fn connect() -> Db {
    Db::new(Postgres::new(options("main", &Log::default())))
}

async fn scalar(db: &Db, sql: &str) -> JsValue {
    db.query(sql, &[]).await.unwrap().first_or_throw().unwrap().values.remove(0)
}

struct Scratch {
    admin: Db,
    name: &'static str,
}

impl Scratch {
    async fn create(name: &'static str) -> Self {
        let admin = connect();
        admin.query(&format!("drop database if exists {name} with (force)"), &[]).await.unwrap();
        admin.query(&format!("create database {name}"), &[]).await.unwrap();
        Self { admin, name }
    }

    fn open(&self, pool: &'static str, log: &Log) -> Db {
        Db::new(Postgres::new(PostgresOptions { database: self.name.to_owned(), ..options(pool, log) }))
    }

    async fn remove(self) {
        self.admin.query(&format!("drop database {} with (force)", self.name), &[]).await.unwrap();
    }
}

#[tokio::test]
async fn values_decode_like_postgres_js() {
    let scratch = Scratch::create("rust_values").await;
    let db = scratch.open("main", &Log::default());
    db.query(r#"create type oracle_mood as enum ('happy', 'very sad, "really"')"#, &[]).await.unwrap();
    let vectors = fixture("values");
    for _ in 0..2 {
        for vector in &vectors {
            let sql = text(&vector[0]);
            let expected = match &vector[1] {
                Value::Array(value) if value[0] == "date" && value[1].is_null() => json!(["number", "NaN"]),
                value => replace_invalid_dates(value),
            };
            assert_eq!(tag(&scalar(&db, sql).await), expected, "{sql}");
        }
    }
    assert!(vectors.len() > 190);
    scratch.remove().await;
}

fn replace_invalid_dates(value: &Value) -> Value {
    match value {
        Value::Array(value) if value.first() == Some(&json!("date")) && value[1].is_null() => json!(["number", "NaN"]),
        Value::Array(values) => values.iter().map(replace_invalid_dates).collect(),
        value => value.clone(),
    }
}

#[tokio::test]
async fn an_unsupported_type_is_an_error() {
    let error = connect().query("select '1 day'::interval as gap", &[]).await.unwrap_err();
    assert_eq!(error.message(), "Column \"gap\" has unsupported type interval");
}

#[tokio::test]
async fn queries_bind_and_fail_like_postgres_js() {
    let scratch = Scratch::create("rust_queries").await;
    let db = scratch.open("main", &Log::default());
    let mut compared = 0;
    for vector in fixture("queries") {
        if vector[0] == "setup" {
            db.query(text(&vector[1]), &[]).await.unwrap();
            continue;
        }
        compared += 1;
        let sql = text(&vector[0]);
        let params: Vec<_> = list(&vector[1]).iter().map(param).collect();
        let context = format!("{sql} {}", vector[1]);
        let expected = &vector[2];
        match db.query(sql, &params).await {
            Ok(rows) => {
                let affected = json!(rows.affected);
                let objects: Vec<_> = rows.into_objects().map(|row| tag(&JsValue::Object(row))[1].clone()).collect();
                assert_eq!(json!(objects), expected["rows"], "{context}");
                if !expected["affected"].is_null() {
                    assert_eq!(affected, expected["affected"], "{context}");
                }
            }
            Err(error) => {
                support::assert_error(&context, &expected["error"], &error);
                let fields: HashMap<_, _> = error
                    .fields()
                    .iter()
                    .filter(|(name, _)| !["code", "line"].contains(name))
                    .map(|(k, v)| (k, tag(v)[1].clone()))
                    .collect();
                assert_eq!(json!(fields), expected["error"]["fields"], "{context}");
                let order: Vec<_> = error.fields().iter().map(|(name, _)| name).collect();
                let expected: Vec<_> =
                    list(&expected["error"]["order"]).iter().filter(|name| *name != "name").collect();
                assert_eq!(json!(order), json!(expected), "{context}");
            }
        }
    }
    assert!(compared > 70);
    scratch.remove().await;
}

fn described(error: &Error, port: u16) -> Value {
    let native_errno = |value: &JsValue| {
        let raw = value.as_f64().filter(|raw| *raw < 0.0 && *raw > -3000.0);
        raw.map_or_else(|| tag(value), |_| json!(["string", "native"]))
    };
    let fields = error.fields().iter().map(|(name, value)| json!([name, native_errno(value)]));
    let fields: Vec<_> = error
        .is("PostgresError")
        .then(|| json!(["name", tag(&"PostgresError".into())]))
        .into_iter()
        .chain(fields)
        .collect();
    let mut outcome =
        json!({ "class": error.class(), "text": error.to_string(), "message": error.message(), "fields": fields });
    if let Some(code) = error.code() {
        outcome["code"] = json!(code);
    }
    if error.is("AggregateError") {
        outcome["errors"] = error.errors().iter().map(|error| described(error, port)).collect();
    }
    let text = outcome.to_string();
    serde_json::from_str(&if port > 1 { text.replace(&port.to_string(), "{port}") } else { text }).unwrap()
}

async fn unreliable_server(refusals: u32, is_ready: bool, resets: bool) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        for accepted in 1..=u32::MAX {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut chunk = [0; 4096];
            let _ = socket.read(&mut chunk).await.unwrap();
            if accepted <= refusals {
                continue;
            }
            if is_ready {
                socket.write_all(b"R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I").await.unwrap();
                let _ = socket.read(&mut chunk).await.unwrap();
            }
            if resets {
                socket.set_zero_linger().unwrap();
            }
        }
    });
    port
}

#[tokio::test]
async fn connection_failures_read_like_postgres_js() {
    let base = options("main", &Log::default());
    let expected: HashMap<String, Value> =
        fixture("connections").into_iter().map(|vector| (text(&vector[0]).to_owned(), vector[1].clone())).collect();
    let served = |port| PostgresOptions { host: "127.0.0.1".to_owned(), port, ..base.clone() };
    for (label, options) in [
        ("refused", served(1)),
        ("refused by name", PostgresOptions { host: "localhost".to_owned(), ..served(1) }),
        ("unknown host", PostgresOptions { host: "nowhere.invalid".to_owned(), ..served(1) }),
        ("wrong password", PostgresOptions { password: "wrong".to_owned(), ..base.clone() }),
        ("missing database", PostgresOptions { database: "nowhere".to_owned(), ..base.clone() }),
        ("reset at startup", served(unreliable_server(0, false, true).await)),
        ("closed twice at startup, then reset", served(unreliable_server(2, false, true).await)),
        ("closed by a query", served(unreliable_server(0, true, false).await)),
        ("reset by a query", served(unreliable_server(0, true, true).await)),
    ] {
        let port = options.port;
        let error = Db::new(Postgres::new(options)).query("select 1", &[]).await.unwrap_err();
        assert_eq!(described(&error, port), expected[label], "{label}");
    }
}

#[tokio::test]
async fn a_lost_connection_fails_the_query_and_the_next_one_reconnects() {
    let base = options("main", &Log::default());
    let address = format!("{}:{}", base.host, base.port);
    let db = Db::new(Postgres::new(PostgresOptions { max_connections: 1, ..base }));
    let killer = connect();
    let pid = scalar(&db, "select pg_backend_pid()").await.as_f64().unwrap();
    let kill = params![pid];
    let terminate = async {
        tokio::time::sleep(Duration::from_millis(200)).await;
        killer.query("select pg_terminate_backend($1)", &kill).await.unwrap();
    };
    let (result, ()) = tokio::join!(db.query("select pg_sleep(30)", &[]), terminate);
    let error = result.unwrap_err();
    assert_eq!(error.to_string(), format!("Error: write CONNECTION_CLOSED {address}"));
    assert_eq!(error.code(), Some("CONNECTION_CLOSED"));

    let next = scalar(&db, "select pg_backend_pid()").await.as_f64().unwrap();
    assert_ne!(next, pid);
    killer.query("select pg_terminate_backend($1)", &params![next]).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_ne!(scalar(&db, "select pg_backend_pid()").await.as_f64(), Some(next));
}

async fn perform(db: Db, scenario: &Value, calls: &AtomicU32) -> Result<u32> {
    let call = calls.fetch_add(1, Ordering::Relaxed) + 1;
    for sql in list(&scenario["statements"]) {
        let result = db.query(text(sql), &[]).await;
        if scenario["swallows"].is_null() {
            result?;
        }
    }
    match scenario["throws"].as_str() {
        Some(message) => {
            let class = if scenario["isPlainObject"] == true { Error::NON_ERROR } else { "Error" };
            let error = Error::new(class, message);
            Err(match scenario["code"].as_str() {
                Some(code) => error.with_code(code),
                None => error,
            })
        }
        None => Ok(call),
    }
}

fn observed(calls: u32, result: Result<Option<u32>>, log: &Log) -> Value {
    let transcript = std::mem::take(&mut *log.lock().unwrap());
    match result {
        Ok(value) => json!({ "calls": calls, "value": value, "transcript": transcript }),
        Err(error) => {
            let text = if error.is_error() { error.to_string() } else { "[object Object]".to_owned() };
            json!({ "calls": calls, "error": text, "transcript": transcript })
        }
    }
}

fn stringify_params(expected: &Value) -> Value {
    let mut expected = expected.clone();
    for entry in expected["transcript"].as_array_mut().unwrap() {
        for param in entry[2].as_array_mut().unwrap() {
            if param.is_number() {
                *param = json!(param.to_string());
            }
        }
    }
    expected
}

#[tokio::test]
async fn transactions_and_locks_issue_the_statements_of_the_typescript_repositories() {
    let log = Log::default();
    let scratch = Scratch::create("rust_sessions").await;
    let db = scratch.open("main", &log);
    let locks = scratch.open("locks", &log);
    let holder = scratch.open("holder", &Log::default());
    let held = holder.dedicated().await.unwrap();
    held.query("select pg_advisory_lock(4242)", &[]).await.unwrap();

    let vectors = fixture("sessions");
    for vector in vectors.iter().filter(|vector| vector[0] == "setup") {
        db.query(text(&vector[1]), &[]).await.unwrap();
    }
    for vector in vectors.iter().filter(|vector| vector[0] != "setup") {
        let scenario = &vector[1];
        db.query("alter sequence oracle_attempts restart", &[]).await.unwrap();
        log.lock().unwrap().clear();
        if scenario["concurrent"] == true {
            assert_eq!(run_concurrently(&db, scenario, &log).await, vector[2], "{}", scenario["name"]);
            continue;
        }

        let calls = AtomicU32::new(0);
        let result = if vector[0] == "transaction" {
            transact(&db, scenario, &calls).await.map(Some)
        } else {
            lock(&locks, &db, scenario, &calls).await
        };
        let mut expected = stringify_params(&vector[2]);
        if scenario["attempt"] == true && expected["calls"] == 1 && expected["error"].is_null() {
            expected["value"] = json!(1);
        }
        assert_eq!(observed(calls.into_inner(), result, &log), expected, "{}", scenario["name"]);
    }
    scratch.remove().await;
}

async fn run_concurrently(db: &Db, scenario: &Value, log: &Log) -> Value {
    let statements: Vec<_> = list(&scenario["statements"]).iter().map(text).collect();
    let outcomes = db
        .transaction(|tx| async move {
            let queries = statements.iter().map(|sql| tx.query(sql, &[]));
            Ok(futures::future::join_all(queries).await)
        })
        .await
        .unwrap();
    let value: Vec<_> = outcomes.into_iter().map(|outcome| outcome.err().map(|error| error.to_string())).collect();
    let transcript = std::mem::take(&mut *log.lock().unwrap());
    let rows = db.query(text(&scenario["rows"]), &[]).await.unwrap().rows;
    let rows: Vec<_> = rows.iter().map(|row| tag(&row.values[0])[1].clone()).collect();
    json!({ "calls": 1, "value": value, "transcript": transcript, "rows": rows })
}

async fn transact(db: &Db, scenario: &Value, calls: &AtomicU32) -> Result<u32> {
    let work = |transaction| perform(transaction, scenario, calls);
    if scenario["nested"] == true {
        return db.in_transaction(|outer| async move { outer.in_transaction_retrying_deadlocks(work).await }).await;
    }
    if scenario["retryDeadlocks"] == true {
        db.in_transaction_retrying_deadlocks(work).await
    } else {
        db.in_transaction(work).await
    }
}

async fn lock(locks: &Db, db: &Db, scenario: &Value, calls: &AtomicU32) -> Result<Option<u32>> {
    let id = i32::try_from(scenario["id"].as_i64().unwrap()).unwrap();
    let lock = scenario["key"].as_str().map_or(Lock::Id(id), |key| Lock::Keyed(id, key));
    let operation = || perform(db.clone(), scenario, calls);
    if scenario["attempt"] == true {
        locks.try_with_lock(lock, operation).await
    } else {
        locks.with_lock(lock, operation).await.map(Some)
    }
}

#[tokio::test]
async fn the_migrator_issues_the_statements_of_kysely() {
    for (set, name, embedded, table, lock_table) in [
        ("yucca-api", "rust_migrator_api", migrations::YUCCA_API, "kysely_migrations", "kysely_migrations_lock"),
        (
            "orchestrator",
            "rust_migrator_orchestrator",
            migrations::ORCHESTRATOR,
            "futo_backups_kysely_migrations",
            "futo_backups_kysely_migrations_lock",
        ),
    ] {
        let log = Log::default();
        let scratch = Scratch::create(name).await;
        let db = scratch.open("main", &log);
        let vectors: Vec<_> = fixture("migrator").into_iter().filter(|vector| vector[0] == set).collect();
        let introspection = vectors.last().unwrap();
        for vector in vectors.iter().take(vectors.len() - 1) {
            for sql in list(&vector[2]["preparation"]) {
                db.query(text(sql), &[]).await.unwrap();
            }
            log.lock().unwrap().clear();
            let goal = text(&vector[2]["goal"]);
            let migrator = Migrator {
                db: db.clone(),
                migrations: embedded,
                table,
                lock_table,
                allow_unordered: goal == "latest unordered",
                clock: Arc::new(FixedClock),
                env: placement(),
            };
            let report = match goal {
                "to" => migrator.migrate_to(text(&vector[2]["argument"])).await,
                "up" => migrator.migrate_up().await,
                "down" => migrator.migrate_down().await,
                _ => migrator.migrate_to_latest().await,
            };
            let results = report.results.map(|results| {
                results
                    .iter()
                    .map(|result| json!([result.name, direction(result.direction), status(result.status)]))
                    .collect::<Vec<_>>()
            });
            let statements: Vec<_> = log.lock().unwrap().iter().map(|entry| summarize(entry, introspection)).collect();
            let actual = json!({
                "error": report.error.map(|error| error.to_string()),
                "results": results,
                "statements": statements,
            });
            assert_eq!(actual, vector[3], "{set} {}", vector[1]);
        }
        scratch.remove().await;
    }
}

fn summarize(entry: &Value, introspection: &Value) -> Value {
    let sql = text(&entry[1]);
    if *sql == introspection[2] {
        assert_eq!(entry[2], introspection[3]);
        return json!(["<introspection>"]);
    }
    if sql.starts_with(|first: char| first.is_ascii_uppercase()) {
        return json!([digest(sql)]);
    }
    let now = json!("2026-01-02T03:04:05.123Z");
    let params = list(&entry[2]).iter().map(|value| if *value == now { json!("<now>") } else { value.clone() });
    std::iter::once(json!(sql)).chain(params).collect()
}

fn direction(direction: Direction) -> &'static str {
    match direction {
        Direction::Up => "Up",
        Direction::Down => "Down",
    }
}

fn status(status: MigrationStatus) -> &'static str {
    match status {
        MigrationStatus::Success => "Success",
        MigrationStatus::Error => "Error",
        MigrationStatus::NotExecuted => "NotExecuted",
    }
}

#[tokio::test]
async fn the_migrator_runs_inside_a_callers_transaction() {
    let scratch = Scratch::create("rust_migrator_nested").await;
    let db = scratch.open("main", &Log::default());
    let result: Result<()> = db
        .transaction(|transaction| async move {
            let migrator = Migrator {
                db: transaction.clone(),
                migrations: migrations::ORCHESTRATOR,
                table: "m",
                lock_table: "l",
                allow_unordered: false,
                clock: Arc::new(FixedClock),
                env: placement(),
            };
            let report = migrator.migrate_to_latest().await;
            assert!(report.error.is_none());
            assert_eq!(report.results.unwrap().len(), 10);
            Err(Error::plain("undo"))
        })
        .await;
    assert_eq!(result.unwrap_err().message(), "undo");
    assert_eq!(scalar(&db, "select count(*) from pg_tables where schemaname = 'public'").await, JsValue::from("0"));
    scratch.remove().await;
}

#[tokio::test]
async fn an_error_on_the_first_use_of_an_enum_inside_a_transaction_is_not_masked() {
    let scratch = Scratch::create("rust_enum_error").await;
    let setup = scratch.open("main", &Log::default());
    setup.query("create type mood as enum ('happy')", &[]).await.unwrap();
    setup.query("create table moods (id int4 primary key, mood mood not null)", &[]).await.unwrap();
    setup.query("insert into moods values (1, 'happy')", &[]).await.unwrap();

    let db = scratch.open("main", &Log::default());
    let insert = "insert into moods values ($1, $2) returning *";
    let result = db.transaction(|tx| async move { tx.query(insert, &params![1, "happy"]).await }).await;
    assert_eq!(result.unwrap_err().code(), Some("23505"));
    scratch.remove().await;
}

#[tokio::test]
async fn a_large_result_with_a_new_enum_does_not_deadlock() {
    let scratch = Scratch::create("rust_enum_rows").await;
    scratch.open("main", &Log::default()).query("create type mood as enum ('happy')", &[]).await.unwrap();
    let fresh = scratch.open("main", &Log::default());
    let select = "select n, 'happy'::mood from generate_series(1, 200000) n";
    let rows = tokio::time::timeout(Duration::from_secs(20), fresh.query(select, &[])).await;
    assert_eq!(rows.unwrap().unwrap().rows.len(), 200_000);
    scratch.remove().await;
}

#[tokio::test]
async fn a_migration_elsewhere_does_not_break_a_remembered_statement() {
    let scratch = Scratch::create("rust_type_change").await;
    let migrating = scratch.open("main", &Log::default());
    let db = Db::new(Postgres::new(PostgresOptions {
        database: scratch.name.to_owned(),
        max_connections: 1,
        ..options("main", &Log::default())
    }));
    migrating.query("create table jobs (id int4, status text)", &[]).await.unwrap();
    let insert = "insert into jobs values ($1, $2) returning *";
    let select = "select * from jobs where status = $1";
    db.query(insert, &params![1, "done"]).await.unwrap();
    db.query(select, &params!["done"]).await.unwrap();

    migrating.query("create type status as enum ('done')", &[]).await.unwrap();
    migrating.query("alter table jobs alter column status type status using status::status", &[]).await.unwrap();
    assert_eq!(db.query(select, &params!["done"]).await.unwrap().rows.len(), 1);
    assert_eq!(db.query(insert, &params![2, "done"]).await.unwrap().rows.len(), 1);
    assert_eq!(db.query(insert, &params![2, "lost"]).await.unwrap_err().code(), Some("22P02"));
    scratch.remove().await;
}

#[tokio::test]
async fn a_migration_elsewhere_does_not_fail_a_statement_inside_a_transaction() {
    let scratch = Scratch::create("rust_column_added").await;
    let migrating = scratch.open("main", &Log::default());
    let db = Db::new(Postgres::new(PostgresOptions {
        database: scratch.name.to_owned(),
        max_connections: 1,
        ..options("main", &Log::default())
    }));
    migrating.query("create table jobs (id int4)", &[]).await.unwrap();
    let insert = "insert into jobs (id) values ($1) returning *";
    let run = || db.transaction(|tx| async move { tx.query(insert, &params![1]).await });
    db.query(insert, &params![1]).await.unwrap();
    run().await.unwrap();

    migrating.query("alter table jobs add column status text not null default 'new'", &[]).await.unwrap();
    let row = run().await.unwrap().first().unwrap();
    assert_eq!(row.get("status"), Some(&JsValue::from("new")));
    scratch.remove().await;
}

#[tokio::test]
async fn a_statement_is_remembered_per_declared_parameter_type() {
    let db = connect();
    let select = "select $1 as value";
    for (param, expected) in [
        (SqlParam::from("t"), JsValue::from("t")),
        (SqlParam::from(true), JsValue::Bool(true)),
        (SqlParam::from(JsDate(7)), JsValue::Date(JsDate(7))),
        (SqlParam::Null, JsValue::Null),
    ] {
        let row = db.query(select, &[param]).await.unwrap().first().unwrap();
        assert_eq!(row.get("value"), Some(&expected));
    }
}

#[tokio::test]
async fn an_abandoned_transaction_rolls_back_and_frees_its_locks() {
    let scratch = Scratch::create("rust_abandoned").await;
    let db = scratch.open("main", &Log::default());
    db.query("create table entries (id int4 primary key)", &[]).await.unwrap();

    let (started, ready) = oneshot::channel();
    let task = tokio::spawn({
        let db = db.clone();
        async move {
            db.transaction(|tx| async move {
                tx.query("insert into entries values (1)", &[]).await?;
                started.send(()).unwrap();
                tx.query("select pg_sleep(1)", &[]).await?;
                std::future::pending::<Result<()>>().await
            })
            .await
        }
    });
    ready.await.unwrap();
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());

    let insert = db.query("insert into entries values (1)", &[]);
    tokio::time::timeout(Duration::from_secs(10), insert).await.unwrap().unwrap();
    scratch.remove().await;
}

#[tokio::test]
async fn an_abandoned_lock_is_released() {
    let locks = connect();
    for lock in [Lock::Id(7001), Lock::Keyed(7001, "key"), Lock::Hashed("key")] {
        let entered = tokio::sync::Notify::new();
        tokio::select! {
            _ = locks.with_lock(lock, || { entered.notify_one(); std::future::pending::<Result<()>>() }) => {}
            () = entered.notified() => {}
        }
        let again = locks.with_lock(lock, || async { Ok(()) });
        tokio::time::timeout(Duration::from_secs(10), again).await.unwrap().unwrap();
    }
}

#[tokio::test]
async fn a_lock_excludes_other_sessions_until_it_is_released() {
    let locks = connect();
    let acquired =
        locks.with_lock(Lock::Id(7002), || locks.try_with_lock(Lock::Id(7002), || async { Ok(()) })).await.unwrap();
    assert_eq!(acquired, None);
    assert_eq!(locks.try_with_lock(Lock::Id(7002), || async { Ok(5) }).await.unwrap(), Some(5));
}

#[tokio::test]
async fn transaction_locks_last_until_the_transaction_ends() {
    let db = connect();
    let probe = "select pg_try_advisory_lock(hashtext('registration:sub')) as free";
    let other = db.clone();
    db.transaction(|tx| async move {
        tx.xact_lock("registration:sub").await?;
        assert_eq!(scalar(&other, probe).await, JsValue::Bool(false));
        Ok(())
    })
    .await
    .unwrap();
    let session = db.dedicated().await.unwrap();
    let free = session.query(probe, &[]).await.unwrap().first().unwrap().values.remove(0);
    assert_eq!(free, JsValue::Bool(true));
}

#[tokio::test]
async fn a_pool_opens_at_most_ten_connections_and_queues_the_rest() {
    let base = options("main", &Log::default());
    let application_name = "rust_pool_limit";
    let postgres = Postgres::new(PostgresOptions { application_name: application_name.to_owned(), ..base });
    let db = Db::new(postgres.clone());
    let queries: Vec<_> = (0..40)
        .map(|_| {
            let db = db.clone();
            tokio::spawn(async move { db.query("select pg_sleep(0.05)", &[]).await.map(|_| ()) })
        })
        .collect();
    for query in queries {
        query.await.unwrap().unwrap();
    }
    let observer = connect();
    let count = "select count(*)::int4 as value from pg_stat_activity where application_name = 'rust_pool_limit'";
    assert_eq!(scalar(&observer, count).await, JsValue::Number(10.0));

    postgres.close().await;
    let gone = async {
        while scalar(&observer, count).await != JsValue::Number(0.0) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), gone).await.unwrap();
    assert_eq!(db.query("select 1", &[]).await.unwrap_err().message(), "driver has already been destroyed");
}

/// Forwards as many connections as `open` has permits. The others wait before their first byte.
async fn gated_server(options: &PostgresOptions, open: Arc<Semaphore>) -> u16 {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = server.local_addr().unwrap().port();
    let target = (options.host.clone(), options.port);
    tokio::spawn(async move {
        while let Ok((mut client, _)) = server.accept().await {
            let (open, target) = (open.clone(), target.clone());
            tokio::spawn(async move {
                open.acquire().await.unwrap().forget();
                let mut upstream = TcpStream::connect(target).await.unwrap();
                let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
            });
        }
    });
    port
}

async fn gated_pool(max_connections: usize, log: &Log) -> (Db, Arc<Semaphore>) {
    let base = options("main", log);
    let open = Arc::new(Semaphore::new(1));
    let port = gated_server(&base, open.clone()).await;
    let host = "127.0.0.1".to_owned();
    (Db::new(Postgres::new(PostgresOptions { host, port, max_connections, ..base })), open)
}

#[tokio::test]
async fn a_freed_connection_goes_to_the_query_that_waits_longest() {
    let log = Log::default();
    let (db, _open) = gated_pool(10, &log).await;
    db.query("select 0", &[]).await.unwrap();
    let work = |id: u32| {
        let db = &db;
        async move {
            db.query(&format!("select 'read {id}'"), &[]).await.unwrap();
            db.query(&format!("select 'write {id}'"), &[]).await.unwrap();
        }
    };
    let all = async { tokio::join!(work(1), work(2), work(3)) };
    tokio::time::timeout(Duration::from_secs(5), all).await.unwrap();
    let ran: Vec<_> = log.lock().unwrap().iter().map(|entry| text(&entry[1]).to_owned()).collect();
    let expected = ["0", "'read 1'", "'read 2'", "'read 3'", "'write 1'", "'write 2'", "'write 3'"];
    assert_eq!(ran, expected.map(|value| format!("select {value}")));
}

#[tokio::test]
async fn an_abandoned_wait_passes_its_connection_on() {
    let (db, open) = gated_pool(2, &Log::default()).await;
    let session = db.dedicated().await.unwrap();
    session.query("select 1", &[]).await.unwrap();
    for _ in 0..3 {
        assert!(tokio::time::timeout(Duration::from_millis(20), db.query("select 1", &[])).await.is_err());
    }
    open.add_permits(1);
    tokio::time::timeout(Duration::from_secs(5), db.query("select 1", &[])).await.unwrap().unwrap();
    session.release().await;
}

#[tokio::test]
async fn a_waiting_query_gets_a_new_connection_when_the_only_one_is_lost() {
    let base = options("main", &Log::default());
    let db = Db::new(Postgres::new(PostgresOptions { max_connections: 1, ..base }));
    let suicide = db.query("select pg_terminate_backend(pg_backend_pid())", &[]);
    let both = async { tokio::join!(suicide, db.query("select 1", &[]), db.query("select 2", &[])) };
    let (lost, second, third) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
    assert!(lost.is_err());
    assert_eq!((second.is_ok(), third.is_ok()), (true, true));
}

#[tokio::test]
async fn closing_a_pool_serves_the_queries_that_wait() {
    let base = options("main", &Log::default());
    let postgres = Postgres::new(PostgresOptions { max_connections: 1, ..base });
    let db = Db::new(postgres.clone());
    let late = async {
        tokio::task::yield_now().await;
        db.query("select 3", &[]).await
    };
    let all = async {
        tokio::join!(db.query("select pg_sleep(0.1)", &[]), db.query("select 2", &[]), postgres.close(), late)
    };
    let (first, second, (), late) = tokio::time::timeout(Duration::from_secs(5), all).await.unwrap();
    assert_eq!((first.is_ok(), second.is_ok()), (true, true));
    assert_eq!(late.unwrap_err().message(), "driver has already been destroyed");
}

#[tokio::test]
async fn an_abandoned_query_counts_against_the_pool_until_the_server_finishes_it() {
    let db = Db::new(Postgres::new(PostgresOptions {
        application_name: "rust_abandoned_queries".to_owned(),
        max_connections: 2,
        ..options("main", &Log::default())
    }));
    for _ in 0..6 {
        let sleeping = db.query("select pg_sleep(0.3)", &[]);
        assert!(tokio::time::timeout(Duration::from_millis(20), sleeping).await.is_err());
    }
    let count =
        "select count(*)::int4 as value from pg_stat_activity where application_name = 'rust_abandoned_queries'";
    assert!(scalar(&connect(), count).await.as_f64().unwrap() <= 2.0);
    tokio::time::timeout(Duration::from_secs(5), db.query("select 1", &[])).await.unwrap().unwrap();
}

#[tokio::test]
async fn a_finished_transaction_refuses_queries() {
    let db = connect();
    let escaped = db.transaction(|tx| async { Ok(tx) }).await.unwrap();
    assert_eq!(escaped.query("select 1", &[]).await.unwrap_err().message(), "Transaction is already committed");
    let open = db.begin().await.unwrap();
    let escaped = open.db();
    open.rollback().await.unwrap();
    assert_eq!(escaped.query("select 1", &[]).await.unwrap_err().message(), "Transaction is already rolled back");
    assert!(escaped.is_transaction());
    assert!(escaped.dedicated().await.is_err());
}

#[tokio::test]
async fn sessions_run_in_utc_under_the_name_postgres_js_uses() {
    let db = connect();
    assert_eq!(scalar(&db, "show timezone").await, JsValue::from("UTC"));
    assert_eq!(scalar(&db, "show application_name").await, JsValue::from("postgres.js"));
}

#[tokio::test]
async fn too_many_parameters_are_refused_before_they_are_sent() {
    let params = vec![SqlParam::Null; 65534];
    let error = connect().query("select 1", &params).await.unwrap_err();
    assert_eq!(error.code(), Some("MAX_PARAMETERS_EXCEEDED"));
}

fn is_send<T: Send>(value: T) -> T {
    value
}

#[tokio::test]
async fn transactions_can_run_on_any_worker_thread() {
    let db = connect();
    let at = JsDate(5);
    let work = is_send(async move {
        let suffix = String::from("x");
        db.in_transaction_retrying_deadlocks(|tx| {
            let suffix = &suffix;
            async move {
                let rows = tx.query("select $1 as at, $2 as suffix", &params![at, suffix]).await?;
                Ok(rows.first_or_throw()?.into_object())
            }
        })
        .await
    });
    let row = tokio::spawn(work).await.unwrap().unwrap();
    assert_eq!(row.get("at"), Some(&JsValue::Date(at)));
    assert_eq!(row.get("suffix"), Some(&JsValue::from("x")));
}

#[test]
fn a_pool_is_a_database() {
    fn accepts(_: &dyn Database) {}
    accepts(&Postgres::new(PostgresOptions::default()));
}
