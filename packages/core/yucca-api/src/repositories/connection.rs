use component::{Ctx, Maybe, Model, Rest, Result, Row, SyncCallback, component};
use db::{Db, FromRow, Sql, SqlParam};
use js_compat::{JsDate, JsValue};

use crate::repositories::repository::{Repository, RepositoryRepository};

#[derive(Clone, Debug, Model, Row)]
pub struct Connection {
    pub id: String,
    pub user_id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub name: String,
    pub created_at: JsDate,
    pub last_seen_at: Option<JsDate>,
    pub client_name: String,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct NewConnection {
    pub user_id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, Model)]
pub struct ConnectionUpdate {
    pub name: Maybe<String>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct ConnectionWithCounts {
    pub id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub name: String,
    pub created_at: JsDate,
    pub last_seen_at: Option<JsDate>,
    pub size_bytes: JsValue,
    pub object_count: JsValue,
    pub billable_bytes: JsValue,
    pub repository_count: JsValue,
    pub session_count: JsValue,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct NewAuditEntry {
    pub action: String,
    pub user_id: Option<String>,
    pub detail: JsValue,
}

pub type AuditRepositories = SyncCallback<(Vec<Repository>,), Vec<NewAuditEntry>>;

#[component]
pub struct ConnectionRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl ConnectionRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create(&self, connection: NewConnection) -> Result<Connection> {
        let sql = "insert into \"connections\" (\"userId\", \"type\", \"name\", \"clientName\") \
             values ($1, $2, $3, $4) returning *";
        let NewConnection { user_id, kind, name } = connection;
        let created = self.db.query(sql, &[user_id.into(), kind.into(), (&name).into(), (&name).into()]).await?;
        Connection::from_row(created.first_or_throw()?)
    }

    pub async fn get_by_id(&self, id: &str) -> Result<Option<Connection>> {
        self.find("select * from \"connections\" where \"id\" = $1", &[id.into()]).await
    }

    async fn find(&self, sql: &str, params: &[SqlParam]) -> Result<Option<Connection>> {
        self.db.query(sql, params).await?.first().map(Connection::from_row).transpose()
    }

    pub async fn get_by_user(&self, user_id: &str) -> Result<Vec<Connection>> {
        let sql = "select * from \"connections\" where \"userId\" = $1 order by \"createdAt\" asc, \"id\" asc";
        self.db.query(sql, &[user_id.into()]).await?.collect()
    }

    pub async fn get_by_user_with_repository_counts(&self, user_id: &str) -> Result<Vec<ConnectionWithCounts>> {
        const COUNTS: &str = "select \"connections\".\"id\", \"connections\".\"type\", \"connections\".\"name\", \
             \"connections\".\"createdAt\", \"connections\".\"lastSeenAt\", \"connectionMetrics\".\"sizeBytes\", \
             \"connectionMetrics\".\"objectCount\", \"connectionMetrics\".\"billableBytes\", \
             (select count(*) as \"count\" from \"repositories\" \
             where \"repositories\".\"connectionId\" = \"connections\".\"id\") as \"repositoryCount\", \
             (select count(*) as \"count\" from \"sessions\" \
             where \"sessions\".\"connectionId\" = \"connections\".\"id\") as \"sessionCount\" from \"connections\" \
             left join \"connectionMetrics\" on \"connectionMetrics\".\"connectionId\" = \"connections\".\"id\" \
             where \"userId\" = $1 order by \"createdAt\" asc, \"id\" asc";
        self.db.query(COUNTS, &[user_id.into()]).await?.collect()
    }

    pub async fn get_by_user_type_client_name(
        &self,
        user_id: &str,
        kind: &str,
        client_name: &str,
    ) -> Result<Option<Connection>> {
        let sql = "select * from \"connections\" where \"userId\" = $1 and \"type\" = $2 and \"clientName\" = $3";
        self.find(sql, &[user_id.into(), kind.into(), client_name.into()]).await
    }

    async fn oldest_of_type(&self, user_id: &str, kind: &str) -> Result<Option<Connection>> {
        let sql = "select * from \"connections\" where \"userId\" = $1 and \"type\" = $2 \
             order by \"createdAt\" asc, \"id\" asc";
        self.find(sql, &[user_id.into(), kind.into()]).await
    }

    pub async fn get_or_create_default(&self, user_id: &str) -> Result<Connection> {
        if let Some(existing) = self.oldest_of_type(user_id, "immich").await? {
            return Ok(existing);
        }
        let user_id = user_id.to_owned();
        self.create(NewConnection { user_id, kind: "immich".into(), name: "Immich".into() }).await
    }

    pub async fn get_or_create_by_type(&self, user_id: &str, kind: &str, name: &str) -> Result<Connection> {
        if let Some(existing) = self.oldest_of_type(user_id, kind).await? {
            return Ok(existing);
        }
        let sql = "insert into \"connections\" (\"userId\", \"type\", \"name\", \"clientName\") \
             values ($1, $2, $3, $4) returning *";
        let created = self.db.query(sql, &[user_id.into(), kind.into(), name.into(), name.into()]).await?;
        Connection::from_row(created.first_or_throw()?)
    }

    pub async fn touch_last_seen(&self, id: &str) -> Result<()> {
        let sql = "update \"connections\" set \"lastSeenAt\" = $1 where \"id\" = $2";
        self.db.query(sql, &[self.ctx.now().into(), id.into()]).await.map(|_| ())
    }

    pub async fn update(&self, id: &str, connection: ConnectionUpdate) -> Result<Connection> {
        let mut sql = Sql::update("connections", |columns| {
            columns.set_defined("name", connection.name.defined());
        });
        sql.filter_eq("id", id).push(" returning *");
        Connection::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        self.db.query("delete from \"connections\" where \"id\" = $1", &[id.into()]).await.map(|_| ())
    }

    pub async fn has_write_once_repositories(&self, id: &str) -> Result<bool> {
        let sql = "select \"id\" from \"repositories\" where \"connectionId\" = $1 and \"worm\" = $2";
        Ok(self.db.query(sql, &[id.into(), true.into()]).await?.first().is_some())
    }

    pub async fn delete_with_repositories(&self, id: &str, audit: AuditRepositories) -> Result<()> {
        self.db.transaction(async |trx| self.delete_audited(&trx, id, &audit).await).await
    }

    async fn delete_audited(&self, trx: &Db, id: &str, audit: &AuditRepositories) -> Result<()> {
        let id = [SqlParam::from(id)];
        trx.query("select \"id\" from \"connections\" where \"id\" = $1 for update", &id).await?;
        let repositories: Vec<Repository> =
            trx.query("select * from \"repositories\" where \"connectionId\" = $1 for update", &id).await?.collect()?;
        let ids: Vec<String> = repositories.iter().map(|repository| repository.id.clone()).collect();

        let entries = audit.call((repositories,))?;
        if !entries.is_empty() {
            trx.run(&insert_audit_entries(entries)?).await?;
        }
        if !ids.is_empty() {
            RepositoryRepository::new(self.ctx.clone(), trx.clone()).record_final_meter_readings(&ids).await?;
        }
        trx.query("delete from \"repositories\" where \"connectionId\" = $1", &id).await?;
        trx.query("delete from \"connections\" where \"id\" = $1", &id).await?;
        Ok(())
    }
}

fn insert_audit_entries(entries: Vec<NewAuditEntry>) -> Result<Sql> {
    let rows = entries.into_iter().map(|entry| {
        let mut columns = db::Columns::default();
        columns.set("action", entry.action);
        columns.set("userId", entry.user_id);
        columns.set("detail", SqlParam::json(&entry.detail)?);
        Ok(columns)
    });
    Ok(Sql::insert_rows("auditLog", rows.collect::<Result<_>>()?))
}
