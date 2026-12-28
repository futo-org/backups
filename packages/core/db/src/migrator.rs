use std::cmp::Ordering;
use std::sync::Arc;

use component::{Clock, EnvSource, Error, Result};
use js_compat::{JsValue, locale_compare};

use crate::{Connection, Db, SqlParam, params};

const LOCK_ROW: &str = "migration_lock";
const STATEMENT_BREAKPOINT: &str = "\n--> statement-breakpoint\n";

const COLUMNS_OF_ALL_TABLES: &str = r#"select "a"."attname" as "column", "a"."attnotnull" as "not_null", "a"."atthasdef" as "has_default", "c"."relname" as "table", "c"."relkind" as "table_type", "ns"."nspname" as "schema", "typ"."typname" as "type", "dtns"."nspname" as "type_schema", col_description(a.attrelid, a.attnum) as "column_description", pg_get_serial_sequence(quote_ident(ns.nspname) || '.' || quote_ident(c.relname), a.attname) as "auto_incrementing" from "pg_catalog"."pg_attribute" as "a" inner join "pg_catalog"."pg_class" as "c" on "a"."attrelid" = "c"."oid" inner join "pg_catalog"."pg_namespace" as "ns" on "c"."relnamespace" = "ns"."oid" inner join "pg_catalog"."pg_type" as "typ" on "a"."atttypid" = "typ"."oid" inner join "pg_catalog"."pg_namespace" as "dtns" on "typ"."typnamespace" = "dtns"."oid" where "c"."relkind" in ($1, $2, $3, $4) and "ns"."nspname" !~ $5 and "ns"."nspname" != $6 and "ns"."nspname" != $7 and has_schema_privilege(ns.nspname, 'USAGE') and "a"."attnum" >= $8 and "a"."attisdropped" != $9 order by "ns"."nspname", "c"."relname", "a"."attnum""#;

const ACQUIRE_LOCK: &str = "
    with set_timeout as (
      select set_config('lock_timeout', '3600000', true) as config_val
    )
    select pg_advisory_lock(3853314791062309107)
    from set_timeout";
const RELEASE_LOCK: &str = "select pg_advisory_unlock(3853314791062309107)";

#[derive(Clone, Debug, PartialEq)]
pub struct Statement {
    pub sql: String,
    pub params: Vec<SqlParam>,
}

impl<T: Into<String>> From<T> for Statement {
    fn from(sql: T) -> Self {
        Self { sql: sql.into(), params: Vec::new() }
    }
}

#[derive(Clone, Copy)]
pub enum Step {
    Script(&'static str),
    Code(fn(&dyn EnvSource) -> Result<Vec<Statement>>),
}

impl Step {
    pub fn statements(self, env: &dyn EnvSource) -> Result<Vec<Statement>> {
        match self {
            Self::Script(text) => {
                Ok(text.trim_end_matches('\n').split(STATEMENT_BREAKPOINT).map(Statement::from).collect())
            }
            Self::Code(build) => build(env),
        }
    }
}

#[derive(Clone, Copy)]
pub struct Migration {
    pub name: &'static str,
    pub up: Step,
    pub down: Step,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationStatus {
    Success,
    Error,
    NotExecuted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MigrationResult {
    pub name: &'static str,
    pub direction: Direction,
    pub status: MigrationStatus,
}

#[derive(Clone, Debug, Default)]
pub struct MigrationReport {
    pub error: Option<Error>,
    pub results: Option<Vec<MigrationResult>>,
}

impl From<Error> for MigrationReport {
    fn from(error: Error) -> Self {
        Self { error: Some(error), results: None }
    }
}

type Outcome = Result<Vec<MigrationResult>, MigrationReport>;

#[derive(Clone)]
pub struct Migrator {
    pub db: Db,
    pub migrations: &'static [Migration],
    pub table: &'static str,
    pub lock_table: &'static str,
    pub allow_unordered: bool,
    pub clock: Arc<dyn Clock>,
    pub env: Arc<dyn EnvSource>,
}

#[derive(Clone, Copy)]
enum Goal<'a> {
    Latest,
    Nothing,
    To(&'a str),
    OneUp,
    OneDown,
}

struct State {
    migrations: Vec<Migration>,
    executed: Vec<Migration>,
    pending: Vec<Migration>,
}

impl Migrator {
    pub async fn migrate_to_latest(&self) -> MigrationReport {
        self.migrate(Goal::Latest).await
    }

    pub async fn migrate_to(&self, name: &str) -> MigrationReport {
        self.migrate(Goal::To(name)).await
    }

    pub async fn migrate_to_nothing(&self) -> MigrationReport {
        self.migrate(Goal::Nothing).await
    }

    pub async fn migrate_up(&self) -> MigrationReport {
        self.migrate(Goal::OneUp).await
    }

    pub async fn migrate_down(&self) -> MigrationReport {
        self.migrate(Goal::OneDown).await
    }

    async fn migrate(&self, goal: Goal<'_>) -> MigrationReport {
        if let Err(error) = self.ensure_bookkeeping().await {
            return error.into();
        }
        match self.run_exclusively(goal).await {
            Ok(results) => MigrationReport { error: None, results: Some(results) },
            Err(report) => report,
        }
    }

    async fn ensure_bookkeeping(&self) -> Result<()> {
        let Self { table, lock_table, .. } = self;
        self.ensure_table(
            table,
            &format!(
                r#"create table if not exists "{table}" ("name" varchar(255) not null primary key, "timestamp" varchar(255) not null)"#
            ),
        )
        .await?;
        self.ensure_table(
            lock_table,
            &format!(
                r#"create table if not exists "{lock_table}" ("id" varchar(255) not null primary key, "is_locked" integer default 0 not null)"#
            ),
        )
        .await?;
        self.ensure_lock_row().await
    }

    async fn ensure_table(&self, table: &str, create: &str) -> Result<()> {
        if self.table_exists(table).await? {
            return Ok(());
        }
        match self.db.query(create, &[]).await {
            Err(error) if !self.table_exists(table).await? => Err(error),
            _ => Ok(()),
        }
    }

    async fn table_exists(&self, table: &str) -> Result<bool> {
        let params = params!["r", "v", "p", "f", "^pg_", "information_schema", "crdb_internal", 0, true];
        let columns = self.db.query(COLUMNS_OF_ALL_TABLES, &params).await?;
        Ok(columns.rows.iter().any(|column| column.get("table").and_then(JsValue::as_str) == Some(table)))
    }

    async fn ensure_lock_row(&self) -> Result<()> {
        if self.lock_row_exists().await? {
            return Ok(());
        }
        let insert = format!(r#"insert into "{}" ("id", "is_locked") values ($1, $2)"#, self.lock_table);
        match self.db.query(&insert, &params![LOCK_ROW, 0]).await {
            Err(error) if !self.lock_row_exists().await? => Err(error),
            _ => Ok(()),
        }
    }

    async fn lock_row_exists(&self) -> Result<bool> {
        let select = format!(r#"select "id" from "{}" where "id" = $1"#, self.lock_table);
        Ok(!self.db.query(&select, &params![LOCK_ROW]).await?.rows.is_empty())
    }

    async fn run_exclusively(&self, goal: Goal<'_>) -> Outcome {
        if self.db.is_transaction() {
            return self.run_locked(self.db.connection(), goal, false).await;
        }
        let connection = self.db.dedicated().await?;
        let outcome = self.run_locked(&*connection, goal, true).await;
        connection.release().await;
        outcome
    }

    async fn run_locked(&self, connection: &dyn Connection, goal: Goal<'_>, own_transaction: bool) -> Outcome {
        let outcome = match connection.query(ACQUIRE_LOCK, &[]).await {
            Ok(_) if own_transaction => self.run_in_transaction(connection, goal).await,
            Ok(_) => self.run(connection, goal).await,
            Err(error) => Err(error.into()),
        };
        connection.query(RELEASE_LOCK, &[]).await?;
        outcome
    }

    async fn run_in_transaction(&self, connection: &dyn Connection, goal: Goal<'_>) -> Outcome {
        connection.query("begin", &[]).await?;
        let outcome = match self.run(connection, goal).await {
            Ok(results) => connection.query("commit", &[]).await.map(|_| results).map_err(MigrationReport::from),
            failed => failed,
        };
        if outcome.is_err() {
            connection.query("rollback", &[]).await?;
        }
        outcome
    }

    async fn run(&self, connection: &dyn Connection, goal: Goal<'_>) -> Outcome {
        let State { migrations, mut executed, pending } = self.state(connection).await?;
        if migrations.is_empty() {
            return Ok(Vec::new());
        }
        let (direction, steps) = match goal {
            Goal::Latest => (Direction::Up, usize::MAX),
            Goal::OneUp => (Direction::Up, 1),
            Goal::Nothing => (Direction::Down, usize::MAX),
            Goal::OneDown => (Direction::Down, 1),
            Goal::To(name) => {
                let position = |list: &[Migration]| list.iter().position(|migration| migration.name == name);
                match (position(&executed), position(&pending)) {
                    (Some(index), _) => (Direction::Down, executed.len() - index - 1),
                    (None, Some(index)) => (Direction::Up, index + 1),
                    (None, None) => return Err(Error::plain(format!("migration \"{name}\" doesn't exist")).into()),
                }
            }
        };
        let queue = match direction {
            Direction::Up => pending,
            Direction::Down => {
                executed.reverse();
                executed
            }
        };
        self.apply(connection, direction, &queue[..steps.min(queue.len())]).await
    }

    async fn apply(&self, connection: &dyn Connection, direction: Direction, queue: &[Migration]) -> Outcome {
        let mut results: Vec<_> = queue
            .iter()
            .map(|migration| MigrationResult { name: migration.name, direction, status: MigrationStatus::NotExecuted })
            .collect();
        for (migration, result) in queue.iter().zip(0..) {
            let outcome = self.apply_one(connection, direction, migration).await;
            results[result].status = if outcome.is_ok() { MigrationStatus::Success } else { MigrationStatus::Error };
            if let Err(error) = outcome {
                return Err(MigrationReport { error: Some(error), results: Some(results) });
            }
        }
        Ok(results)
    }

    async fn apply_one(&self, connection: &dyn Connection, direction: Direction, migration: &Migration) -> Result<()> {
        let step = if direction == Direction::Up { migration.up } else { migration.down };
        for Statement { sql, params } in step.statements(&*self.env)? {
            connection.query(&sql, &params).await?;
        }
        let table = self.table;
        match direction {
            Direction::Up => {
                let insert = format!(r#"insert into "{table}" ("name", "timestamp") values ($1, $2)"#);
                connection.query(&insert, &params![migration.name, self.clock.now().to_iso_string()]).await?
            }
            Direction::Down => {
                let delete = format!(r#"delete from "{table}" where "name" = $1"#);
                connection.query(&delete, &params![migration.name]).await?
            }
        };
        Ok(())
    }

    async fn state(&self, connection: &dyn Connection) -> Result<State> {
        let mut migrations = self.migrations.to_vec();
        migrations.sort_by_key(|migration| migration.name);

        let select = format!(r#"select "name", "timestamp" from "{}""#, self.table);
        let mut records: Vec<(String, String)> = connection
            .query(&select, &[])
            .await?
            .rows
            .into_iter()
            .map(|mut row| (text(row.take("timestamp")), text(row.take("name"))))
            .collect();
        records.sort_by(executed_order);

        let executed = records
            .iter()
            .map(|(_, name)| {
                migrations.iter().find(|migration| migration.name == name).copied().ok_or_else(|| {
                    Error::plain(format!("corrupted migrations: previously executed migration {name} is missing"))
                })
            })
            .collect::<Result<Vec<_>>>()?;
        if !self.allow_unordered {
            ensure_in_order(&migrations, &executed)?;
        }
        let pending = migrations
            .iter()
            .filter(|migration| !executed.iter().any(|done| done.name == migration.name))
            .copied()
            .collect();
        Ok(State { migrations, executed, pending })
    }
}

fn text(value: Option<JsValue>) -> String {
    match value {
        Some(JsValue::String(text)) => text,
        _ => String::new(),
    }
}

fn executed_order(left: &(String, String), right: &(String, String)) -> Ordering {
    left.0.cmp(&right.0).then_with(|| locale_compare(&left.1, &right.1))
}

fn ensure_in_order(migrations: &[Migration], executed: &[Migration]) -> Result<()> {
    match migrations.iter().zip(executed).enumerate().find(|(_, (expected, found))| expected.name != found.name) {
        None => Ok(()),
        Some((index, (expected, found))) => Err(Error::plain(format!(
            "corrupted migrations: expected previously executed migration {} to be at index {index} but {} was found in \
             its place. New migrations must always have a name that comes alphabetically after the last executed \
             migration.",
            found.name, expected.name
        ))),
    }
}
