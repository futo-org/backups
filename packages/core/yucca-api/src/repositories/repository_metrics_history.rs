use component::{Ctx, Maybe, Model, Result, Row, component};
use db::{Db, FromRow, Sql};
use js_compat::{JsDate, parse_date};

use crate::schema::enums::BackupStatus;
use crate::schema::tables::repository_metrics_history::RepositoryMetricsHistory;
use crate::utils::backup_schedule::system_zone;
use crate::utils::js;
use crate::utils::pagination::{CursorPage, to_cursor_page};

#[derive(Clone, Debug, Default, Model)]
pub struct NewRepositoryMetricsHistory {
    pub id: Maybe<String>,
    pub repository_id: String,
    pub created_at: Maybe<JsDate>,
    pub size_bytes: Maybe<f64>,
    pub started: Maybe<JsDate>,
    pub backup: Maybe<JsDate>,
    pub backup_status: Maybe<BackupStatus>,
    pub backup_duration: Maybe<f64>,
}

#[derive(Clone, Debug, Model)]
pub struct RepositoryHistoryOptions {
    pub repository_id: String,
    #[model(optional)]
    pub cursor: Option<String>,
    pub limit: f64,
}

#[derive(Model, Row)]
struct Outcome {
    backup_status: Option<BackupStatus>,
}

fn insert(entry: NewRepositoryMetricsHistory) -> Sql {
    Sql::insert_into("repositoryMetricsHistory", |columns| {
        columns.set_defined("id", entry.id.defined());
        columns.set("repositoryId", entry.repository_id);
        columns.set_defined("createdAt", entry.created_at.defined());
        columns.set_defined("sizeBytes", entry.size_bytes.defined());
        columns.set_defined("started", entry.started.defined());
        columns.set_defined("backup", entry.backup.defined());
        columns.set_defined("backupStatus", entry.backup_status.map(|status| status.as_str()).defined());
        columns.set_defined("backupDuration", entry.backup_duration.defined());
    })
}

#[component]
pub struct RepositoryMetricsHistoryRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl RepositoryMetricsHistoryRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create(&self, entry: NewRepositoryMetricsHistory) -> Result<RepositoryMetricsHistory> {
        let mut sql = insert(entry);
        sql.push(" returning *");
        RepositoryMetricsHistory::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn record_outcome(&self, entry: NewRepositoryMetricsHistory) -> Result<Option<BackupStatus>> {
        const PREVIOUS: &str = "select \"backupStatus\" from \"repositoryMetricsHistory\" where \"repositoryId\" = $1 \
             and \"backupStatus\" in ($2, $3, $4) order by \"createdAt\" desc, \"id\" desc limit $5";
        self.db
            .in_transaction(async |transaction| {
                let id = || (&entry.repository_id).into();
                let lock = "select \"id\" from \"repositories\" where \"id\" = $1 for no key update";
                transaction.query(lock, &[id()]).await?;
                let [complete, warn, failed] = [BackupStatus::Complete, BackupStatus::Warn, BackupStatus::Failed]
                    .map(|status| status.as_str().into());
                let previous = transaction.query(PREVIOUS, &[id(), complete, warn, failed, 1.into()]).await?;
                let previous = previous.first().map(Outcome::from_row).transpose()?;
                transaction.run(&insert(entry)).await?;
                Ok(previous.and_then(|outcome| outcome.backup_status))
            })
            .await
    }

    pub async fn list(&self, options: RepositoryHistoryOptions) -> Result<CursorPage<RepositoryMetricsHistory>> {
        let RepositoryHistoryOptions { repository_id, cursor, limit } = options;
        let mut sql = Sql::new("select \"repositoryMetricsHistory\".* from \"repositoryMetricsHistory\"");
        sql.filter_eq("repositoryId", repository_id);
        if let Some(cursor) = cursor {
            let before = parse_date(&cursor, &system_zone(&self.ctx)).ok_or_else(js::invalid_date)?;
            sql.filter().push("\"createdAt\" < ").bind(before);
        }
        sql.push(" order by \"createdAt\" desc, \"id\" desc").limit(limit + 1.0);
        let rows = self.db.run(&sql).await?.collect()?;
        to_cursor_page(rows, limit, "createdAt", |row: &RepositoryMetricsHistory| row.created_at.to_iso_string())
    }
}
