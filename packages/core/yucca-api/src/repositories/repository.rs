use component::{Ctx, Maybe, Model, Rest, Result, Row, component};
use db::{Db, FromRow, Sql};
use http_server::schema::guid;
use js_compat::JsValue;

use crate::dto::pagination::SortOrder;
use crate::repositories::connection::{NewAuditEntry, insert_audit_entries};
use crate::schema::tables::repository::Repository;
use crate::utils::pagination::{CursorPage, to_cursor_page};

#[derive(Clone, Debug, Default, Model)]
pub struct NewRepository {
    pub id: Maybe<String>,
    pub user_id: String,
    pub connection_id: String,
    pub name: String,
    pub worm: Maybe<bool>,
    pub site_code: Maybe<String>,
    pub storage_cluster_code: Maybe<String>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct RepositoryUpdate {
    pub name: Maybe<String>,
    pub worm: Maybe<bool>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryDetails {
    pub id: String,
    pub user_id: String,
    pub worm: bool,
    pub name: String,
    pub site_code: String,
    pub storage_cluster_code: String,
    pub connection_id: String,
    pub connection_type: String,
    pub metrics: JsValue,
    pub meter: JsValue,
    pub schedule: JsValue,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryStorage {
    pub id: String,
    pub storage_cluster_code: String,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryLocation {
    pub id: String,
    pub user_id: String,
    pub site_code: String,
    pub storage_cluster_code: String,
}

#[derive(Clone, Debug, Model)]
pub struct RepositoryOwner {
    pub id: String,
    pub name: String,
    pub email: String,
    pub disabled: bool,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryWithOwner {
    pub id: String,
    pub name: String,
    pub worm: bool,
    pub site_code: String,
    pub storage_cluster_code: String,
    pub connection_id: String,
    pub connection_type: String,
    pub user: RepositoryOwner,
    pub metrics: JsValue,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct ConnectionTypeStats {
    pub connection_type: String,
    pub count: String,
    pub size_bytes: String,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RepositorySiteCode {
    pub site_code: String,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum RepositorySortField {
    Name,
    Size,
    LastBackup,
}

impl RepositorySortField {
    fn key(self, repository: &str, metrics: &str) -> String {
        match self {
            Self::Name => format!("\"{repository}\".\"name\""),
            Self::Size => format!("coalesce(\"{metrics}\".\"sizeBytes\", 0)"),
            Self::LastBackup => format!("coalesce(\"{metrics}\".\"lastBackup\", '-infinity'::timestamptz)"),
        }
    }
}

#[derive(Clone, Debug, Model)]
pub struct RepositoryListOptions {
    #[model(optional)]
    pub cursor: Option<String>,
    pub limit: f64,
    pub sort: RepositorySortField,
    pub order: SortOrder,
    #[model(optional)]
    pub user_id: Option<String>,
    #[model(optional)]
    pub q: Option<String>,
    #[model(optional)]
    pub connection_type: Option<String>,
    #[model(optional)]
    pub site_code: Option<String>,
    #[model(optional)]
    pub worm: Option<bool>,
    #[model(optional)]
    pub status: Option<String>,
}

pub(crate) fn metrics_json(sql: &mut Sql) -> &mut Sql {
    sql.push("json_build_object('sizeBytes', coalesce(\"repositoryMetrics\".\"sizeBytes\", ").bind(0).push(
        "), 'lastStarted', \"repositoryMetrics\".\"lastStarted\", 'lastBackup', \"repositoryMetrics\".\"lastBackup\", \
         'lastBackupStatus', \"repositoryMetrics\".\"lastBackupStatus\", \
         'lastBackupDuration', \"repositoryMetrics\".\"lastBackupDuration\") as \"metrics\"",
    )
}

pub(crate) fn meter_json(sql: &mut Sql) -> &mut Sql {
    sql.push("json_build_object('sizeBytes', coalesce(\"repositoryMeter\".\"sizeBytes\", ")
        .bind(0)
        .push("), 'objectCount', coalesce(\"repositoryMeter\".\"objectCount\", ")
        .bind(0)
        .push("), 'lastUpdated', \"repositoryMeter\".\"timestamp\") as \"meter\"")
}

fn select_details() -> Sql {
    let mut sql = Sql::new("select \"repositories\".*, \"connections\".\"type\" as \"connectionType\", ");
    metrics_json(&mut sql).push(", ");
    meter_json(&mut sql).push(
        ", case when \"repositorySchedules\".\"repositoryId\" is not null then json_build_object(\
         'paused', \"repositorySchedules\".\"paused\", 'overdueSince', \"repositorySchedules\".\"overdueSince\") \
         else null end as \"schedule\" from \"repositories\" \
         inner join \"connections\" on \"connections\".\"id\" = \"repositories\".\"connectionId\" \
         left join \"repositoryMetrics\" on \"repositoryMetrics\".\"id\" = \"repositories\".\"id\" \
         left join \"repositoryMeter\" on \"repositoryMeter\".\"repositoryId\" = \"repositories\".\"id\" \
         left join \"repositorySchedules\" on \"repositorySchedules\".\"repositoryId\" = \"repositories\".\"id\"",
    );
    sql
}

fn select_with_owner() -> Sql {
    let mut sql = Sql::new(
        "select \"repositories\".\"id\", \"repositories\".\"name\", \"repositories\".\"worm\", \
         \"repositories\".\"siteCode\", \"repositories\".\"storageClusterCode\", \"repositories\".\"connectionId\", \
         \"connections\".\"type\" as \"connectionType\", json_build_object('id', \"users\".\"id\", \
         'name', \"users\".\"name\", 'email', \"users\".\"email\", 'disabled', \"users\".\"disabled\") as \"user\", ",
    );
    metrics_json(&mut sql).push(
        " from \"repositories\" inner join \"users\" on \"users\".\"id\" = \"repositories\".\"userId\" \
         inner join \"connections\" on \"connections\".\"id\" = \"repositories\".\"connectionId\" \
         left join \"repositoryMetrics\" on \"repositoryMetrics\".\"id\" = \"repositories\".\"id\"",
    );
    sql
}

fn select_page(options: RepositoryListOptions) -> Sql {
    let RepositoryListOptions { cursor, limit, sort, order, .. } = options;
    let sort_key = sort.key("repositories", "repositoryMetrics");
    let mut sql = select_with_owner();
    if let Some(cursor) = cursor {
        let comparison = if order == SortOrder::Asc { ">" } else { "<" };
        let cursor_key = sort.key("cursorRepository", "cursorMetrics");
        sql.filter()
            .push(&format!(
                "({sort_key}, \"repositories\".\"id\") {comparison} (select {cursor_key}, \"cursorRepository\".\"id\" \
                 from \"repositories\" as \"cursorRepository\" left join \"repositoryMetrics\" as \"cursorMetrics\" \
                 on \"cursorMetrics\".\"id\" = \"cursorRepository\".\"id\" where \"cursorRepository\".\"id\" = "
            ))
            .bind(cursor)
            .push(")");
    }
    if let Some(user_id) = options.user_id {
        sql.filter_eq("repositories.userId", user_id);
    }
    if let Some(q) = options.q {
        let pattern = format!("%{}%", escape_like(&q));
        sql.filter().push("(\"repositories\".\"name\" ilike ").bind(&pattern);
        sql.push(" or \"users\".\"email\" ilike ").bind(pattern).push(")");
    }
    if let Some(connection_type) = options.connection_type {
        sql.filter_eq("connections.type", connection_type);
    }
    if let Some(site_code) = options.site_code {
        sql.filter_eq("repositories.siteCode", site_code);
    }
    if let Some(worm) = options.worm {
        sql.filter_eq("repositories.worm", worm);
    }
    match options.status.as_deref() {
        Some("none") => {
            sql.filter().push("\"repositoryMetrics\".\"lastBackupStatus\" is null");
        }
        Some(status) => {
            sql.filter_eq("repositoryMetrics.lastBackupStatus", status);
        }
        None => {}
    }
    let order = order.as_str();
    sql.push(&format!(" order by {sort_key} {order}, \"repositories\".\"id\" {order}")).limit(limit + 1.0);
    sql
}

fn escape_like(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        if matches!(character, '%' | '_' | '\\') {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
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

    pub async fn create(&self, repository: NewRepository) -> Result<RepositoryDetails> {
        let mut sql = Sql::insert_into("repositories", |columns| {
            columns.set_defined("id", repository.id.defined());
            columns.set("userId", repository.user_id);
            columns.set("connectionId", repository.connection_id);
            columns.set("name", repository.name);
            columns.set_defined("worm", repository.worm.defined());
            columns.set_defined("siteCode", repository.site_code.defined());
            columns.set_defined("storageClusterCode", repository.storage_cluster_code.defined());
        });
        sql.push(" returning *");
        let created = Repository::from_row(self.db.run(&sql).await?.first_or_throw()?)?;
        self.get(&created.id).await
    }

    pub async fn get_storage_by_user(&self, user_id: &str) -> Result<Vec<RepositoryStorage>> {
        let sql = "select \"id\", \"storageClusterCode\" from \"repositories\" where \"userId\" = $1 \
             union select \"repositoryId\" as \"id\", \"storageClusterCode\" from \"repositoryMeterHistory\" \
             where \"userId\" = $2";
        self.db.query(sql, &[user_id.into(), user_id.into()]).await?.collect()
    }

    pub async fn get_all(&self) -> Result<Vec<RepositoryLocation>> {
        let sql = "select \"id\", \"userId\", \"siteCode\", \"storageClusterCode\" from \"repositories\"";
        self.db.query(sql, &[]).await?.collect()
    }

    pub async fn get(&self, id: &str) -> Result<RepositoryDetails> {
        let mut sql = select_details();
        sql.filter_eq("repositories.id", id);
        RepositoryDetails::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    /// PostgreSQL refuses a malformed uuid with an error, where a missing repository is wanted.
    pub async fn find(&self, id: &str) -> Result<Option<RepositoryDetails>> {
        if guid().parse(id.into()).is_err() {
            return Ok(None);
        }
        let mut sql = select_details();
        sql.filter_eq("repositories.id", id);
        self.db.run(&sql).await?.first().map(RepositoryDetails::from_row).transpose()
    }

    pub async fn get_by_user(&self, user_id: &str) -> Result<Vec<RepositoryDetails>> {
        let mut sql = select_details();
        sql.filter_eq("repositories.userId", user_id);
        self.db.run(&sql).await?.collect()
    }

    pub async fn list(&self, options: RepositoryListOptions) -> Result<CursorPage<RepositoryWithOwner>> {
        let limit = options.limit;
        let rows = self.db.run(&select_page(options)).await?.collect()?;
        to_cursor_page(rows, limit, "id", |row: &RepositoryWithOwner| row.id.clone())
    }

    pub async fn stats_by_connection_type(&self) -> Result<Vec<ConnectionTypeStats>> {
        let sql = "select \"connections\".\"type\" as \"connectionType\", count(*) as \"count\", \
             coalesce(sum(\"repositoryMetrics\".\"sizeBytes\"), $1) as \"sizeBytes\" from \"repositories\" \
             inner join \"connections\" on \"connections\".\"id\" = \"repositories\".\"connectionId\" \
             left join \"repositoryMetrics\" on \"repositoryMetrics\".\"id\" = \"repositories\".\"id\" \
             group by \"connections\".\"type\" order by \"connections\".\"type\"";
        self.db.query(sql, &["0".into()]).await?.collect()
    }

    pub async fn site_codes(&self) -> Result<Vec<RepositorySiteCode>> {
        self.db.query("select distinct \"siteCode\" from \"repositories\" order by \"siteCode\"", &[]).await?.collect()
    }

    pub async fn get_with_owner(&self, id: &str) -> Result<RepositoryWithOwner> {
        let mut sql = select_with_owner();
        sql.filter_eq("repositories.id", id);
        RepositoryWithOwner::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn update(&self, id: &str, repository: RepositoryUpdate) -> Result<RepositoryDetails> {
        let mut sql = Sql::update("repositories", |columns| {
            columns.set_defined("name", repository.name.defined());
            columns.set_defined("worm", repository.worm.defined());
        });
        sql.filter_eq("id", id);
        self.db.run(&sql).await?;
        self.get(id).await
    }

    pub async fn disable_worm(&self, id: &str, audit: NewAuditEntry) -> Result<()> {
        let audit = insert_audit_entries(vec![audit]);
        self.db
            .transaction(async |trx| {
                trx.query("update \"repositories\" set \"worm\" = $1 where \"id\" = $2", &[false.into(), id.into()])
                    .await?;
                trx.run(&audit?).await.map(|_| ())
            })
            .await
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

    pub async fn delete(&self, id: &str, audit: NewAuditEntry) -> Result<()> {
        let audit = insert_audit_entries(vec![audit]);
        self.db
            .transaction(async |trx| {
                trx.run(&audit?).await?;
                Self::new(self.ctx.clone(), trx.clone()).record_final_meter_readings(&[id.to_owned()]).await?;
                trx.query("delete from \"repositories\" where \"id\" = $1", &[id.into()]).await.map(|_| ())
            })
            .await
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
}
