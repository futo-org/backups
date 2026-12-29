use component::{Ctx, Model, Result, Row, component};
use db::{Db, params};
use js_compat::JsValue;

use crate::utils::js;

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ConnectionRollup {
    pub connection_id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub size_bytes: f64,
    pub object_count: f64,
    pub repository_count: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ConnectionMetric {
    pub connection_id: String,
    pub size_bytes: f64,
    pub object_count: f64,
    pub billable_bytes: f64,
    pub repository_count: f64,
}

#[derive(Model, Row)]
struct RollupRow {
    connection_id: String,
    #[model(rename = "type")]
    kind: String,
    size_bytes: JsValue,
    object_count: JsValue,
    repository_count: JsValue,
}

impl From<RollupRow> for ConnectionRollup {
    fn from(row: RollupRow) -> Self {
        Self {
            connection_id: row.connection_id,
            kind: row.kind,
            size_bytes: js::to_number(&row.size_bytes),
            object_count: js::to_number(&row.object_count),
            repository_count: js::to_number(&row.repository_count),
        }
    }
}

#[component]
pub struct ConnectionMetricsRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl ConnectionMetricsRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn get_rollups(&self) -> Result<Vec<ConnectionRollup>> {
        const ROLLUPS: &str = "select \"connections\".\"id\" as \"connectionId\", \
             \"connections\".\"type\" as \"type\", \
             coalesce(sum(\"repositoryMeter\".\"sizeBytes\"), 0) as \"sizeBytes\", \
             coalesce(sum(\"repositoryMeter\".\"objectCount\"), 0) as \"objectCount\", \
             count(\"repositories\".\"id\") as \"repositoryCount\" from \"connections\" \
             left join \"repositories\" on \"repositories\".\"connectionId\" = \"connections\".\"id\" \
             left join \"repositoryMeter\" on \"repositoryMeter\".\"repositoryId\" = \"repositories\".\"id\" \
             group by \"connections\".\"id\", \"connections\".\"type\"";
        let rows: Vec<RollupRow> = self.db.query(ROLLUPS, &[]).await?.collect()?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    pub async fn upsert(&self, metric: ConnectionMetric) -> Result<()> {
        const UPSERT: &str = "insert into \"connectionMetrics\" (\"connectionId\", \"sizeBytes\", \"objectCount\", \
             \"billableBytes\", \"repositoryCount\", \"updatedAt\") values ($1, $2, $3, $4, $5, $6) \
             on conflict (\"connectionId\") do update set \"sizeBytes\" = $7, \"objectCount\" = $8, \
             \"billableBytes\" = $9, \"repositoryCount\" = $10, \"updatedAt\" = $11";
        let ConnectionMetric { connection_id, size_bytes, object_count, billable_bytes, repository_count } = metric;
        let params = params![
            connection_id,
            size_bytes,
            object_count,
            billable_bytes,
            repository_count,
            self.ctx.now(),
            size_bytes,
            object_count,
            billable_bytes,
            repository_count,
            self.ctx.now(),
        ];
        self.db.query(UPSERT, &params).await.map(|_| ())
    }
}
