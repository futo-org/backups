use component::{Ctx, Model, Result, component};
use db::{Db, params};

#[derive(Clone, Debug, Model, PartialEq)]
pub struct MeterReading {
    pub size_bytes: f64,
    pub object_count: f64,
    pub storage_cluster_code: String,
}

#[component]
pub struct MeterRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl MeterRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn record(&self, repository_id: &str, reading: MeterReading) -> Result<()> {
        const UPSERT: &str = "insert into \"repositoryMeter\" (\"repositoryId\", \"sizeBytes\", \"objectCount\", \
             \"storageClusterCode\", \"timestamp\") values ($1, $2, $3, $4, $5) \
             on conflict (\"repositoryId\") do update set \"sizeBytes\" = $6, \"objectCount\" = $7, \
             \"storageClusterCode\" = $8, \"timestamp\" = $9";
        const APPEND: &str = "insert into \"repositoryMeterHistory\" (\"repositoryId\", \"userId\", \"connectionId\", \
             \"connectionType\", \"sizeBytes\", \"objectCount\", \"storageClusterCode\", \"timestamp\") \
             select \"repositories\".\"id\", \"repositories\".\"userId\", \"repositories\".\"connectionId\", \
             \"connections\".\"type\", cast($1 as bigint) as \"sizeBytes\", cast($2 as bigint) as \"objectCount\", \
             cast($3 as text) as \"storageClusterCode\", cast($4 as timestamptz) as \"timestamp\" \
             from \"repositories\" inner join \"connections\" \
             on \"connections\".\"id\" = \"repositories\".\"connectionId\" where \"repositories\".\"id\" = $5";
        let MeterReading { size_bytes, object_count, storage_cluster_code } = reading;
        let now = self.ctx.now();
        let latest = params![
            repository_id,
            size_bytes,
            object_count,
            &storage_cluster_code,
            now,
            size_bytes,
            object_count,
            &storage_cluster_code,
            now,
        ];
        let history = params![size_bytes, object_count, storage_cluster_code, now, repository_id];
        self.db
            .transaction(async |tx| {
                tx.query(UPSERT, &latest).await?;
                tx.query(APPEND, &history).await.map(|_| ())
            })
            .await
    }
}
