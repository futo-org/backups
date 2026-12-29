use component::{Maybe, Model, Result, component};
use db::{Db, FromRow, Sql, params};
use js_compat::{JsDate, JsValue};

use crate::schema::tables::support_log_session::SupportLogSession;
use crate::utils::js;

const DEFAULT_LIMIT: f64 = 100.0;

#[derive(Clone, Debug, Default, Model)]
pub struct NewSupportLogSession {
    pub id: Maybe<String>,
    pub user_id: String,
    pub connection_id: Maybe<String>,
    pub job_id: String,
    pub job_name: String,
    pub includes_paths: bool,
    pub client_version: Maybe<String>,
    pub line_count: Maybe<f64>,
    pub byte_count: Maybe<f64>,
    pub batch_count: Maybe<f64>,
    pub dropped_line_count: Maybe<f64>,
    pub created_at: Maybe<JsDate>,
    pub last_batch_at: Maybe<JsDate>,
    pub finished_at: Maybe<JsDate>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct SupportLogSessionStats {
    pub lines: f64,
    pub bytes: f64,
    pub batches: f64,
    pub dropped_lines: f64,
    #[model(optional)]
    pub last_batch_at: Option<JsDate>,
    pub finished: bool,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum SupportLogStatsOutcome {
    Applied,
    Duplicate,
    Missing,
}

fn with_numeric_counts(mut session: SupportLogSession) -> SupportLogSession {
    for count in
        [&mut session.line_count, &mut session.byte_count, &mut session.batch_count, &mut session.dropped_line_count]
    {
        *count = JsValue::Number(js::to_number(count));
    }
    session
}

fn increment_stats(id: &str, stats: SupportLogSessionStats) -> Sql {
    let mut sql = Sql::new("update \"supportLogSessions\" set \"lineCount\" = \"lineCount\" + ");
    sql.bind(stats.lines).push(", \"byteCount\" = \"byteCount\" + ").bind(stats.bytes);
    sql.push(", \"batchCount\" = \"batchCount\" + ").bind(stats.batches);
    sql.push(", \"droppedLineCount\" = \"droppedLineCount\" + ").bind(stats.dropped_lines);
    match stats.last_batch_at {
        Some(at) => sql.push(", \"lastBatchAt\" = greatest(\"lastBatchAt\", ").bind(at).push(")"),
        None => sql.push(", \"lastBatchAt\" = \"lastBatchAt\""),
    };
    sql.push(if stats.finished {
        ", \"finishedAt\" = coalesce(\"finishedAt\", now())"
    } else {
        ", \"finishedAt\" = \"finishedAt\""
    });
    sql.filter_eq("id", id);
    sql
}

#[component]
pub struct SupportLogSessionRepository {
    db: Db,
}

#[component]
impl SupportLogSessionRepository {
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    pub async fn create(&self, session: NewSupportLogSession) -> Result<SupportLogSession> {
        let mut sql = Sql::insert_into("supportLogSessions", |columns| {
            columns.set_defined("id", session.id.defined());
            columns.set("userId", session.user_id);
            columns.set_defined("connectionId", session.connection_id.defined());
            columns.set("jobId", session.job_id);
            columns.set("jobName", session.job_name);
            columns.set("includesPaths", session.includes_paths);
            columns.set_defined("clientVersion", session.client_version.defined());
            columns.set_defined("lineCount", session.line_count.defined());
            columns.set_defined("byteCount", session.byte_count.defined());
            columns.set_defined("batchCount", session.batch_count.defined());
            columns.set_defined("droppedLineCount", session.dropped_line_count.defined());
            columns.set_defined("createdAt", session.created_at.defined());
            columns.set_defined("lastBatchAt", session.last_batch_at.defined());
            columns.set_defined("finishedAt", session.finished_at.defined());
        });
        sql.push(" returning *");
        SupportLogSession::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn get_by_id(&self, id: &str) -> Result<Option<SupportLogSession>> {
        let session = self.db.query("select * from \"supportLogSessions\" where \"id\" = $1", &[id.into()]).await?;
        session.first().map(SupportLogSession::from_row).transpose()
    }

    pub async fn get_by_user(&self, user_id: &str, limit: Option<f64>) -> Result<Vec<SupportLogSession>> {
        let sql = "select * from \"supportLogSessions\" where \"userId\" = $1 order by \"createdAt\" desc limit $2";
        let params = params![user_id, limit.unwrap_or(DEFAULT_LIMIT)];
        let sessions: Vec<SupportLogSession> = self.db.query(sql, &params).await?.collect()?;
        Ok(sessions.into_iter().map(with_numeric_counts).collect())
    }

    pub async fn add_stats(
        &self,
        id: &str,
        report_id: &str,
        stats: SupportLogSessionStats,
    ) -> Result<SupportLogStatsOutcome> {
        self.db
            .transaction(async |trx| {
                let lock = "select \"id\" from \"supportLogSessions\" where \"id\" = $1 for update";
                if trx.query(lock, &[id.into()]).await?.first().is_none() {
                    return Ok(SupportLogStatsOutcome::Missing);
                }
                let report = "insert into \"supportLogSessionReports\" (\"id\", \"sessionId\") values ($1, $2) \
                     on conflict (\"id\") do nothing returning \"id\"";
                if trx.query(report, &[report_id.into(), id.into()]).await?.first().is_none() {
                    return Ok(SupportLogStatsOutcome::Duplicate);
                }
                trx.run(&increment_stats(id, stats)).await?;
                Ok(SupportLogStatsOutcome::Applied)
            })
            .await
    }
}
