use component::{Maybe, Model, Result, component};
use db::{Columns, Db, FromRow, Sql};
use js_compat::JsDate;

use crate::schema::enums::BackupStatus;
use crate::schema::tables::repository_metrics::RepositoryMetrics;

#[derive(Clone, Copy, Debug, Default, Model)]
pub struct RepositoryMetricsUpdate {
    pub size_bytes: Maybe<f64>,
    pub last_started: Maybe<JsDate>,
    pub last_backup: Maybe<JsDate>,
    pub last_backup_duration: Maybe<f64>,
    pub last_backup_status: Maybe<BackupStatus>,
    pub last_successful_backup: Maybe<JsDate>,
}

impl RepositoryMetricsUpdate {
    fn fill(self, columns: &mut Columns) {
        columns.set_defined("sizeBytes", self.size_bytes.defined());
        columns.set_defined("lastStarted", self.last_started.defined());
        columns.set_defined("lastBackup", self.last_backup.defined());
        columns.set_defined("lastBackupDuration", self.last_backup_duration.defined());
        columns.set_defined("lastBackupStatus", self.last_backup_status.map(|status| status.as_str()).defined());
        columns.set_defined("lastSuccessfulBackup", self.last_successful_backup.defined());
    }
}

#[component]
pub struct RepositoryMetricsRepository {
    db: Db,
}

#[component]
impl RepositoryMetricsRepository {
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    pub async fn save(&self, id: &str, metrics: RepositoryMetricsUpdate) -> Result<RepositoryMetrics> {
        let mut sql = Sql::insert_into("repositoryMetrics", |columns| {
            columns.set("id", id);
            if metrics.size_bytes.is_absent() {
                columns.set("sizeBytes", 0);
            }
            metrics.fill(columns);
        });
        sql.push(" on conflict (\"id\") do update set ").assign(|columns| metrics.fill(columns)).push(" returning *");
        RepositoryMetrics::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn get(&self, id: &str) -> Result<Option<RepositoryMetrics>> {
        let sql = "select \"repositoryMetrics\".* from \"repositoryMetrics\" where \"id\" = $1";
        self.db.query(sql, &[id.into()]).await?.first().map(RepositoryMetrics::from_row).transpose()
    }
}
