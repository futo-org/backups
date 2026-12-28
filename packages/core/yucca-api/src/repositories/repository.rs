use component::{Ctx, Model, Rest, Result, Row, component};
use db::{Db, Sql};

#[derive(Clone, Debug, Model, Row)]
pub struct Repository {
    pub id: String,
    pub user_id: String,
    pub worm: bool,
    pub name: String,
    pub site_code: String,
    pub storage_cluster_code: String,
    pub connection_id: String,
    #[model(rest)]
    pub rest: Rest,
}

#[component]
pub struct RepositoryRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl RepositoryRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn get_by_ids(&self, ids: &[String]) -> Result<Vec<Repository>> {
        let mut sql = Sql::new("select * from \"repositories\"");
        sql.filter_in("id", ids);
        self.db.run(&sql).await?.collect()
    }

    pub async fn reparent(&self, ids: &[String], connection_id: &str) -> Result<()> {
        let mut sql = Sql::update("repositories", |columns| {
            columns.set("connectionId", connection_id);
        });
        sql.filter_in("id", ids);
        self.db.run(&sql).await.map(|_| ())
    }

    pub async fn record_final_meter_readings(&self, repository_ids: &[String]) -> Result<()> {
        let mut sql = Sql::new(
            "insert into \"repositoryMeterHistory\" (\"repositoryId\", \"userId\", \"connectionId\", \
             \"connectionType\", \"sizeBytes\", \"objectCount\", \"storageClusterCode\", \"timestamp\") \
             select \"repositories\".\"id\", \"repositories\".\"userId\", \"repositories\".\"connectionId\", \
             \"connections\".\"type\", cast(",
        );
        sql.bind(0).push(" as bigint) as \"sizeBytes\", cast(");
        sql.bind(0).push(" as bigint) as \"objectCount\", \"repositories\".\"storageClusterCode\", cast(");
        sql.bind(self.ctx.now()).push(
            " as timestamptz) as \"timestamp\" from \"repositories\" \
             inner join \"connections\" on \"connections\".\"id\" = \"repositories\".\"connectionId\" \
             where \"repositories\".\"id\" in ",
        );
        sql.bind_list(repository_ids);
        self.db.run(&sql).await.map(|_| ())
    }
}
