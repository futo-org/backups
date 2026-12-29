use component::{Ctx, Model, Rest, Result, Row, ToJs, component};
use db::{Db, FromRow, Sql, SqlParam};
use js_compat::{JsDate, JsValue};

use crate::schema::enums::BackupStatus;
use crate::schema::tables::repository_schedule::BackupSchedule;
use crate::utils::backup_schedule::AttemptCounts;
use crate::utils::js;

#[derive(Clone, Debug, Model)]
pub struct ReportedSchedule {
    pub schedules: Vec<BackupSchedule>,
    pub paused: bool,
    pub grace_seconds: f64,
}

#[derive(Clone, Debug, Model, Row)]
pub struct OverdueCandidate {
    pub repository_id: String,
    pub schedules: Vec<BackupSchedule>,
    pub grace_seconds: f64,
    pub schedule_updated_at: JsDate,
    pub overdue_since: Option<JsDate>,
    pub repository_name: String,
    pub connection_id: String,
    pub connection_name: String,
    pub email: String,
    pub last_successful_backup: Option<JsDate>,
    pub last_started: Option<JsDate>,
    pub last_backup: Option<JsDate>,
    pub last_backup_status: Option<BackupStatus>,
    pub on_overdue: Option<bool>,
    pub overdue_grace_hours: Option<f64>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Model, Row)]
struct Attempts {
    backup_status: Option<BackupStatus>,
    count: JsValue,
}

#[derive(Model, Row)]
struct Announcement {
    overdue_notified_at: Option<JsDate>,
}

const SELECT_SCHEDULED: &str = "select \"repositorySchedules\".\"repositoryId\", \
     \"repositorySchedules\".\"schedules\", \"repositorySchedules\".\"graceSeconds\", \
     \"repositorySchedules\".\"updatedAt\" as \"scheduleUpdatedAt\", \"repositorySchedules\".\"overdueSince\", \
     \"repositories\".\"name\" as \"repositoryName\", \"connections\".\"id\" as \"connectionId\", \
     \"connections\".\"name\" as \"connectionName\", \"users\".\"email\", \
     \"repositoryMetrics\".\"lastSuccessfulBackup\", \"repositoryMetrics\".\"lastStarted\", \
     \"repositoryMetrics\".\"lastBackup\", \"repositoryMetrics\".\"lastBackupStatus\", \
     coalesce(\"overrides\".\"onOverdue\", \"defaults\".\"onOverdue\") as \"onOverdue\", \
     coalesce(\"overrides\".\"overdueGraceHours\", \"defaults\".\"overdueGraceHours\") as \"overdueGraceHours\" \
     from \"repositorySchedules\" \
     inner join \"repositories\" on \"repositories\".\"id\" = \"repositorySchedules\".\"repositoryId\" \
     inner join \"connections\" on \"connections\".\"id\" = \"repositories\".\"connectionId\" \
     inner join \"users\" on \"users\".\"id\" = \"repositories\".\"userId\" \
     left join \"repositoryMetrics\" on \"repositoryMetrics\".\"id\" = \"repositories\".\"id\" \
     left join \"connectionBackupNotificationPreferences\" as \"overrides\" \
     on \"overrides\".\"connectionId\" = \"connections\".\"id\" \
     left join \"backupNotificationPreferences\" as \"defaults\" on \"defaults\".\"userId\" = \"users\".\"id\"";
const SCHEDULED_ORDER: &str = " order by \"connections\".\"id\", \"repositories\".\"name\"";

fn select_scheduled() -> Sql {
    let mut sql = Sql::new(SELECT_SCHEDULED);
    sql.filter_eq("users.disabled", false);
    sql
}

#[component]
pub struct RepositoryScheduleRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl RepositoryScheduleRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn save(&self, repository_id: &str, reported: ReportedSchedule) -> Result<()> {
        const SAVE: &str = "insert into \"repositorySchedules\" \
             (\"repositoryId\", \"schedules\", \"paused\", \"graceSeconds\") values ($1, $2, $3, $4) \
             on conflict (\"repositoryId\") do update set \"schedules\" = \"excluded\".\"schedules\", \
             \"paused\" = \"excluded\".\"paused\", \"graceSeconds\" = \"excluded\".\"graceSeconds\", \
             \"updatedAt\" = $5, \"overdueSince\" = $6, \"overdueNotifiedAt\" = $7 \
             where (\"repositorySchedules\".\"schedules\" is distinct from \"excluded\".\"schedules\" \
             or \"repositorySchedules\".\"paused\" is distinct from \"excluded\".\"paused\" \
             or \"repositorySchedules\".\"graceSeconds\" is distinct from \"excluded\".\"graceSeconds\")";
        let params = [
            repository_id.into(),
            SqlParam::json(&reported.schedules.to_js())?,
            reported.paused.into(),
            reported.grace_seconds.into(),
            self.ctx.now().into(),
            SqlParam::Null,
            SqlParam::Null,
        ];
        self.db.query(SAVE, &params).await.map(|_| ())
    }

    pub async fn get_overdue_candidates(&self) -> Result<Vec<OverdueCandidate>> {
        let mut sql = select_scheduled();
        sql.filter_eq("repositorySchedules.paused", false);
        sql.filter().push("\"repositorySchedules\".\"overdueSince\" is null");
        sql.filter().push("jsonb_array_length(\"repositorySchedules\".\"schedules\") > ").bind(0);
        sql.push(SCHEDULED_ORDER);
        self.db.run(&sql).await?.collect()
    }

    pub async fn get_unannounced_overdue(&self) -> Result<Vec<OverdueCandidate>> {
        let mut sql = select_scheduled();
        sql.filter().push("\"repositorySchedules\".\"overdueSince\" is not null");
        sql.filter().push("\"repositorySchedules\".\"overdueNotifiedAt\" is null");
        sql.push(SCHEDULED_ORDER);
        self.db.run(&sql).await?.collect()
    }

    pub async fn count_attempts_since(&self, repository_id: &str, since: JsDate) -> Result<AttemptCounts> {
        let sql = "select \"backupStatus\", count(*) as \"count\" from \"repositoryMetricsHistory\" \
             where \"repositoryId\" = $1 and \"createdAt\" > $2 and \"backupStatus\" in ($3, $4) \
             group by \"backupStatus\"";
        let [failed, skipped] = [BackupStatus::Failed, BackupStatus::Skipped];
        let params = [repository_id.into(), since.into(), failed.as_str().into(), skipped.as_str().into()];
        let rows: Vec<Attempts> = self.db.query(sql, &params).await?.collect()?;
        let count = |status| {
            let attempts = rows.iter().find(|row| row.backup_status == Some(status));
            attempts.map_or(0.0, |attempts| js::to_number(&attempts.count))
        };
        Ok(AttemptCounts { failed: count(failed), skipped: count(skipped) })
    }

    pub async fn mark_overdue(&self, repository_id: &str, since: JsDate, reference: JsDate) -> Result<bool> {
        const MARK: &str = "update \"repositorySchedules\" set \"overdueSince\" = $1 where \"repositoryId\" = $2 \
             and \"overdueSince\" is null and \"paused\" = $3 \
             and date_trunc('milliseconds', \"repositorySchedules\".\"updatedAt\") <= $4 \
             and not exists (select \"repositoryMetrics\".\"id\" from \"repositoryMetrics\" \
             where \"repositoryMetrics\".\"id\" = $5 \
             and date_trunc('milliseconds', \"repositoryMetrics\".\"lastSuccessfulBackup\") > $6) \
             returning \"repositoryId\"";
        let params = [
            since.into(),
            repository_id.into(),
            false.into(),
            reference.into(),
            repository_id.into(),
            reference.into(),
        ];
        Ok(self.db.query(MARK, &params).await?.first().is_some())
    }

    pub async fn mark_announced(&self, repository_ids: &[String]) -> Result<()> {
        let mut sql = Sql::update("repositorySchedules", |columns| {
            columns.set("overdueNotifiedAt", self.ctx.now());
        });
        sql.filter_in("repositoryId", repository_ids);
        sql.filter().push("\"overdueSince\" is not null");
        sql.filter().push("\"overdueNotifiedAt\" is null");
        self.db.run(&sql).await.map(|_| ())
    }

    pub async fn clear_overdue(&self, repository_id: &str) -> Result<bool> {
        const CLEAR: &str = "update \"repositorySchedules\" set \"overdueSince\" = $1, \"overdueNotifiedAt\" = $2 \
             from (select \"repositoryId\", \"overdueNotifiedAt\" from \"repositorySchedules\" \
             where \"repositoryId\" = $3) as \"previous\" \
             where \"repositorySchedules\".\"repositoryId\" = \"previous\".\"repositoryId\" \
             and \"repositorySchedules\".\"overdueSince\" is not null returning \"previous\".\"overdueNotifiedAt\"";
        let cleared = self.db.query(CLEAR, &[SqlParam::Null, SqlParam::Null, repository_id.into()]).await?;
        let previous = cleared.first().map(Announcement::from_row).transpose()?;
        Ok(previous.is_some_and(|previous| previous.overdue_notified_at.is_some()))
    }
}
