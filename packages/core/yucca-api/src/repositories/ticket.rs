use component::model::open;
use component::{Ctx, Foreign, FromJs, Maybe, Model, Rest, Result, Row, ToJs, component};
use db::{Db, Sql};
use js_compat::{JsDate, JsObject, JsValue};

use crate::schema::enums::TicketAction;
use crate::schema::tables::ticket::Ticket;

#[derive(Clone, Debug, Model)]
pub struct NewTicket {
    pub token: String,
    pub oidc_state: String,
    pub oidc_code_verifier: String,
    pub user_id: String,
    pub repository_id: Maybe<String>,
    pub connection_id: Maybe<String>,
    pub action: TicketAction,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TicketTarget {
    Repository(String),
    Connection(String),
}

impl ToJs for TicketTarget {
    fn to_js(&self) -> JsValue {
        let target = match self {
            Self::Repository(id) => JsObject::new().with("repositoryId", id.as_str()),
            Self::Connection(id) => JsObject::new().with("connectionId", id.as_str()),
        };
        target.into()
    }
}

impl FromJs for TicketTarget {
    fn from_js(value: JsValue) -> Result<Self> {
        let mut target = open(value, "TicketTarget")?;
        match target.remove("repositoryId") {
            Some(id) => String::from_js(id).map(Self::Repository),
            None => String::from_js(target.remove("connectionId").unwrap_or_default()).map(Self::Connection),
        }
    }
}

#[derive(Clone, Debug, Model, Row)]
pub struct ActiveTicket {
    pub id: String,
    pub action: TicketAction,
    pub repository_id: Option<String>,
    pub repository_name: Option<String>,
    pub connection_id: Option<String>,
    pub connection_name: Option<String>,
    pub connection_size_bytes: JsValue,
    pub connection_repository_count: JsValue,
    pub metrics: JsObject,
    pub meter: JsObject,
    #[model(rest)]
    pub rest: Rest,
}

#[component]
pub struct TicketRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl TicketRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create(&self, ticket: NewTicket) -> Result<Ticket> {
        let mut sql = Sql::insert_into("tickets", |columns| {
            columns.set("token", ticket.token);
            columns.set("oidcState", ticket.oidc_state);
            columns.set("oidcCodeVerifier", ticket.oidc_code_verifier);
            columns.set("userId", ticket.user_id);
            columns.set_defined("repositoryId", ticket.repository_id.defined());
            columns.set_defined("connectionId", ticket.connection_id.defined());
            columns.set("action", ticket.action.as_str());
            columns.set("expiresAt", ticket.expires_at);
        });
        sql.push(" returning *");
        self.db.run(&sql).await?.take_first_or_throw()
    }

    pub async fn get_pending(&self, oidc_state: &str) -> Result<Option<Ticket>> {
        let sql = "select \"tickets\".* from \"tickets\" where \"tickets\".\"oidcState\" = $1 \
             and \"tickets\".\"validAt\" is null and \"tickets\".\"consumedAt\" is null \
             and \"tickets\".\"expiresAt\" > $2";
        self.db.query(sql, &[oidc_state.into(), self.ctx.now().into()]).await?.take_first()
    }

    pub async fn get_active(&self, id: &str, token: &str) -> Result<Option<ActiveTicket>> {
        const SQL: &str = "select \"tickets\".\"id\", \"tickets\".\"action\", \"tickets\".\"repositoryId\", \
             \"repositories\".\"name\" as \"repositoryName\", \"tickets\".\"connectionId\", \
             \"connections\".\"name\" as \"connectionName\", \
             \"connectionMetrics\".\"sizeBytes\" as \"connectionSizeBytes\", \
             (select count(*) as \"count\" from \"repositories\" as \"connectionRepositories\" \
             where \"connectionRepositories\".\"connectionId\" = \"tickets\".\"connectionId\") \
             as \"connectionRepositoryCount\", \
             json_build_object('sizeBytes', coalesce(\"repositoryMetrics\".\"sizeBytes\", $1), \
             'lastStarted', \"repositoryMetrics\".\"lastStarted\", \
             'lastBackup', \"repositoryMetrics\".\"lastBackup\", \
             'lastBackupStatus', \"repositoryMetrics\".\"lastBackupStatus\", \
             'lastBackupDuration', \"repositoryMetrics\".\"lastBackupDuration\") as \"metrics\", \
             json_build_object('sizeBytes', coalesce(\"repositoryMeter\".\"sizeBytes\", $2), \
             'objectCount', coalesce(\"repositoryMeter\".\"objectCount\", $3), \
             'lastUpdated', \"repositoryMeter\".\"timestamp\") as \"meter\" from \"tickets\" \
             left join \"repositories\" on \"repositories\".\"id\" = \"tickets\".\"repositoryId\" \
             left join \"repositoryMetrics\" on \"repositoryMetrics\".\"id\" = \"repositories\".\"id\" \
             left join \"repositoryMeter\" on \"repositoryMeter\".\"repositoryId\" = \"repositories\".\"id\" \
             left join \"connections\" on \"connections\".\"id\" = \"tickets\".\"connectionId\" \
             left join \"connectionMetrics\" on \"connectionMetrics\".\"connectionId\" = \"connections\".\"id\" \
             where \"tickets\".\"id\" = $4 and \"tickets\".\"token\" = $5 and \"tickets\".\"validAt\" is not null \
             and \"tickets\".\"consumedAt\" is null and \"tickets\".\"expiresAt\" > $6";
        let params = [0.into(), 0.into(), 0.into(), id.into(), token.into(), self.ctx.now().into()];
        self.db.query(SQL, &params).await?.take_first()
    }

    pub async fn activate(&self, id: &str) -> Result<Option<Ticket>> {
        let sql = "update \"tickets\" set \"validAt\" = $1 \
             where \"id\" = $2 and \"validAt\" is null and \"expiresAt\" > $3 returning *";
        let params = [self.ctx.now().into(), id.into(), self.ctx.now().into()];
        self.db.query(sql, &params).await?.take_first()
    }

    pub async fn spend(
        &self,
        id: &str,
        token: &str,
        action: TicketAction,
        target: TicketTarget,
    ) -> Result<Option<Foreign<Ticket>>> {
        let mut sql = Sql::update("tickets", |columns| {
            columns.set("consumedAt", self.ctx.now());
        });
        sql.filter_eq("id", id).filter_eq("token", token).filter_eq("action", action.as_str());
        match target {
            TicketTarget::Repository(id) => sql.filter_eq("repositoryId", id),
            TicketTarget::Connection(id) => sql.filter_eq("connectionId", id),
        };
        sql.filter().push("\"validAt\" is not null").filter().push("\"consumedAt\" is null");
        sql.filter().push("\"expiresAt\" > ").bind(self.ctx.now()).push(" returning *");
        Ok(self.db.run(&sql).await?.take_first::<Ticket>()?.map(Foreign::from))
    }

    pub async fn delete_expired(&self) -> Result<()> {
        let sql = "delete from \"tickets\" where \"expiresAt\" < $1";
        self.db.query(sql, &[self.ctx.now().into()]).await.map(|_| ())
    }
}
