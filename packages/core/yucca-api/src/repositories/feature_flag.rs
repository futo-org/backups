use component::{Ctx, Model, Result, Row, component};
use db::Db;
use js_compat::{JsDate, JsValue};

use crate::schema::tables::user_feature_flag_override::UserFeatureFlagOverride;

#[derive(Clone, Debug, Model, Row)]
pub struct FeatureFlagCount {
    pub flag: String,
    pub count: JsValue,
}

#[derive(Clone, Debug, Model, Row)]
pub struct FeatureFlagUser {
    pub user_id: String,
    pub email: String,
    pub value: bool,
    pub set_by: String,
    pub reason: Option<String>,
    pub updated_at: JsDate,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserEmail {
    pub id: String,
    pub email: String,
}

#[component]
pub struct FeatureFlagRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl FeatureFlagRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn get_by_user(&self, user_id: &str) -> Result<Vec<UserFeatureFlagOverride>> {
        let sql = "select * from \"userFeatureFlagOverride\" where \"userId\" = $1 order by \"flag\" asc";
        self.db.query(sql, &[user_id.into()]).await?.collect()
    }

    pub async fn upsert(
        &self,
        user_id: &str,
        flag: &str,
        value: bool,
        set_by: &str,
        #[js(optional)] reason: Option<&str>,
    ) -> Result<UserFeatureFlagOverride> {
        let sql = "insert into \"userFeatureFlagOverride\" (\"userId\", \"flag\", \"value\", \"setBy\", \"reason\") \
             values ($1, $2, $3, $4, $5) on conflict (\"userId\", \"flag\") do update set \"value\" = $6, \
             \"setBy\" = $7, \"reason\" = $8, \"updatedAt\" = $9 returning *";
        let params = db::params![user_id, flag, value, set_by, reason, value, set_by, reason, self.ctx.now()];
        self.db.query(sql, &params).await?.take_first_or_throw()
    }

    pub async fn delete(&self, user_id: &str, flag: &str) -> Result<()> {
        let sql = "delete from \"userFeatureFlagOverride\" where \"userId\" = $1::uuid and \"flag\" = $2";
        self.db.query(sql, &[user_id.into(), flag.into()]).await.map(|_| ())
    }

    pub async fn counts_by_flag(&self) -> Result<Vec<FeatureFlagCount>> {
        let sql = "select \"flag\", count(*) as \"count\" from \"userFeatureFlagOverride\" group by \"flag\"";
        self.db.query(sql, &[]).await?.collect()
    }

    pub async fn list_by_flag(&self, flag: &str) -> Result<Vec<FeatureFlagUser>> {
        let sql = "select \"userFeatureFlagOverride\".\"userId\", \"users\".\"email\", \
             \"userFeatureFlagOverride\".\"value\", \"userFeatureFlagOverride\".\"setBy\", \
             \"userFeatureFlagOverride\".\"reason\", \"userFeatureFlagOverride\".\"updatedAt\" \
             from \"userFeatureFlagOverride\" \
             inner join \"users\" on \"users\".\"id\" = \"userFeatureFlagOverride\".\"userId\" \
             where \"flag\" = $1 order by \"users\".\"email\" asc";
        self.db.query(sql, &[flag.into()]).await?.collect()
    }

    pub async fn users_without_override(&self, flag: &str, count: f64) -> Result<Vec<UserEmail>> {
        let sql = "select \"users\".\"id\", \"users\".\"email\" from \"users\" where \"users\".\"disabled\" = $1 \
             and not exists (select \"userFeatureFlagOverride\".\"id\" from \"userFeatureFlagOverride\" \
             where \"userFeatureFlagOverride\".\"userId\" = \"users\".\"id\" \
             and \"userFeatureFlagOverride\".\"flag\" = $2) \
             order by \"users\".\"createdAt\" asc, \"users\".\"id\" asc limit $3";
        self.db.query(sql, &[false.into(), flag.into(), count.into()]).await?.collect()
    }
}
