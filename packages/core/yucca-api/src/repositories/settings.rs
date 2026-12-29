use component::{Ctx, Result, component};
use db::{Db, SqlParam};
use indexmap::IndexMap;
use js_compat::{JsObject, JsValue};

use crate::schema::tables::settings::Settings;

#[component]
pub struct SettingsRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl SettingsRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn list(&self) -> Result<Vec<Settings>> {
        self.db.query("select * from \"settings\" order by \"scope\" asc", &[]).await?.collect()
    }

    pub async fn get_all(&self) -> Result<IndexMap<String, JsValue>> {
        let rows: Vec<Settings> = self.db.query("select * from \"settings\"", &[]).await?.collect()?;
        Ok(rows.into_iter().map(|row| (row.scope, row.value)).collect())
    }

    pub async fn get(&self, scope: &str) -> Result<Option<JsValue>> {
        let sql = "select * from \"settings\" where \"scope\" = $1";
        let row: Option<Settings> = self.db.query(sql, &[scope.into()]).await?.take_first()?;
        Ok(row.map(|row| row.value))
    }

    pub async fn set(&self, scope: &str, value: JsObject) -> Result<Settings> {
        let sql = "insert into \"settings\" (\"scope\", \"value\") values ($1, $2) \
             on conflict (\"scope\") do update set \"value\" = $3, \"updatedAt\" = $4 returning *";
        let value = SqlParam::json(&value.into())?;
        let params = [scope.into(), value.clone(), value, self.ctx.now().into()];
        self.db.query(sql, &params).await?.take_first_or_throw()
    }

    pub async fn delete(&self, scope: &str) -> Result<()> {
        self.db.query("delete from \"settings\" where \"scope\" = $1", &[scope.into()]).await.map(|_| ())
    }
}
