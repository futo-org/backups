use component::{Ctx, Maybe, Model, Rest, Result, Row, component};
use db::{Db, FromRow, Sql};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct Session {
    pub id: String,
    pub user_id: String,
    pub access_token: String,
    pub connection_id: Option<String>,
    pub kind: Option<String>,
    pub created_at: Option<JsDate>,
    pub last_seen_at: Option<JsDate>,
    pub last_seen_ip: Option<String>,
    pub user_agent: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Default, Model)]
pub struct NewSession {
    pub id: Maybe<String>,
    pub user_id: String,
    pub connection_id: Maybe<String>,
    pub access_token: String,
    pub kind: Maybe<String>,
    pub created_at: Maybe<JsDate>,
    pub last_seen_at: Maybe<JsDate>,
    pub last_seen_ip: Maybe<String>,
    pub user_agent: Maybe<String>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct SessionOwner {
    pub id: String,
    pub user_id: String,
}

#[derive(Clone, Debug, Model, Row)]
pub struct SessionActivity {
    pub id: String,
    pub kind: Option<String>,
    pub created_at: Option<JsDate>,
    pub last_seen_at: Option<JsDate>,
    pub last_seen_ip: Option<String>,
    pub user_agent: Option<String>,
    pub connection_id: Option<String>,
    pub connection_name: Option<String>,
    pub connection_type: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Default, Model)]
pub struct SessionClient {
    pub last_seen_ip: Maybe<String>,
    pub user_agent: Maybe<String>,
}

#[component]
pub struct SessionRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl SessionRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create(&self, session: NewSession) -> Result<Session> {
        let mut sql = Sql::insert_into("sessions", |columns| {
            columns.set_defined("id", session.id.defined());
            columns.set("userId", session.user_id);
            columns.set_defined("connectionId", session.connection_id.defined());
            columns.set("accessToken", session.access_token);
            columns.set_defined("kind", session.kind.defined());
            columns.set_defined("createdAt", session.created_at.defined());
            columns.set_defined("lastSeenAt", session.last_seen_at.defined());
            columns.set_defined("lastSeenIp", session.last_seen_ip.defined());
            columns.set_defined("userAgent", session.user_agent.defined());
        });
        sql.push(" returning *");
        Session::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn get_by_user(&self, user_id: &str) -> Result<Vec<SessionOwner>> {
        let sql = "select \"id\", \"userId\" from \"sessions\" where \"userId\" = $1";
        self.db.query(sql, &[user_id.into()]).await?.collect()
    }

    pub async fn get_activity_by_user(&self, user_id: &str) -> Result<Vec<SessionActivity>> {
        const ACTIVITY: &str = "select \"sessions\".\"id\", \"sessions\".\"kind\", \"sessions\".\"createdAt\", \
             \"sessions\".\"lastSeenAt\", \"sessions\".\"lastSeenIp\", \"sessions\".\"userAgent\", \
             \"sessions\".\"connectionId\", \"connections\".\"name\" as \"connectionName\", \
             \"connections\".\"type\" as \"connectionType\" from \"sessions\" \
             left join \"connections\" on \"connections\".\"id\" = \"sessions\".\"connectionId\" \
             where \"sessions\".\"userId\" = $1 \
             order by \"sessions\".\"lastSeenAt\" desc nulls last, \"sessions\".\"createdAt\" desc nulls last, \
             \"sessions\".\"id\"";
        self.db.query(ACTIVITY, &[user_id.into()]).await?.collect()
    }

    pub async fn touch(&self, id: &str, activity: SessionClient) -> Result<()> {
        let now = self.ctx.now();
        let mut sql = Sql::update("sessions", |columns| {
            columns.set_defined("lastSeenIp", activity.last_seen_ip.defined());
            columns.set_defined("userAgent", activity.user_agent.defined());
            columns.set("lastSeenAt", now);
        });
        sql.filter_eq("id", id);
        self.db.run(&sql).await.map(|_| ())
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        self.db.query("delete from \"sessions\" where \"id\" = $1", &[id.into()]).await.map(|_| ())
    }

    pub async fn delete_owned(&self, user_id: &str, id: &str) -> Result<bool> {
        let sql = "delete from \"sessions\" where \"id\" = $1 and \"userId\" = $2";
        Ok(self.db.query(sql, &[id.into(), user_id.into()]).await?.affected() > 0)
    }

    pub async fn delete_other_web_sessions(&self, user_id: &str, keep_id: &str) -> Result<f64> {
        let sql = "delete from \"sessions\" where \"userId\" = $1 and \"kind\" = $2 and \"id\" != $3";
        let deleted = self.db.query(sql, &[user_id.into(), "web".into(), keep_id.into()]).await?;
        Ok(deleted.affected() as f64)
    }

    pub async fn delete_by_user(&self, user_id: &str) -> Result<()> {
        self.db.query("delete from \"sessions\" where \"userId\" = $1", &[user_id.into()]).await.map(|_| ())
    }
}
