use component::{Maybe, Model, Result, Row, component};
use db::{Db, Sql};
use js_compat::{JsDate, to_number};

use crate::schema::tables::user_allowlist::UserAllowlist;
use crate::utils::pagination::{CursorPage, to_cursor_page};

#[derive(Clone, Debug, Default, Model)]
pub struct NewAllowlistEntry {
    pub id: Maybe<String>,
    pub email: Maybe<String>,
    pub invite_code: String,
    pub invited: Maybe<bool>,
    pub invite_used: Maybe<bool>,
    pub invite_used_at: Maybe<JsDate>,
    pub invite_email_sent_at: Maybe<JsDate>,
    pub discord_user_id: Maybe<String>,
    pub discord_username: Maybe<String>,
    pub batch_id: Maybe<String>,
    pub created_at: Maybe<JsDate>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct AllowlistEntryUpdate {
    pub email: Maybe<String>,
    pub invited: Maybe<bool>,
    pub invite_email_sent_at: Maybe<JsDate>,
}

#[derive(Clone, Debug, Model)]
pub struct AllowlistListOptions {
    #[model(optional)]
    pub cursor: Option<String>,
    pub limit: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct InviteCount {
    pub source: String,
    pub state: String,
    pub count: f64,
}

#[derive(Clone, Debug, Model, Row)]
pub struct AllowlistEntryId {
    pub id: String,
}

#[derive(Row)]
struct InviteCountRow {
    source: String,
    state: String,
    count: String,
}

#[component]
pub struct UserAllowlistRepository {
    db: Db,
}

#[component]
impl UserAllowlistRepository {
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    pub async fn create(&self, entry: NewAllowlistEntry) -> Result<UserAllowlist> {
        let mut sql = Sql::insert_into("userAllowlist", |columns| {
            columns.set_defined("id", entry.id.defined());
            columns.set_defined("email", entry.email.defined());
            columns.set("inviteCode", entry.invite_code);
            columns.set_defined("invited", entry.invited.defined());
            columns.set_defined("inviteUsed", entry.invite_used.defined());
            columns.set_defined("inviteUsedAt", entry.invite_used_at.defined());
            columns.set_defined("inviteEmailSentAt", entry.invite_email_sent_at.defined());
            columns.set_defined("discordUserId", entry.discord_user_id.defined());
            columns.set_defined("discordUsername", entry.discord_username.defined());
            columns.set_defined("batchId", entry.batch_id.defined());
            columns.set_defined("createdAt", entry.created_at.defined());
        });
        sql.push(" returning *");
        self.db.run(&sql).await?.take_first_or_throw()
    }

    pub async fn list(&self, options: AllowlistListOptions) -> Result<CursorPage<UserAllowlist>> {
        let mut sql = Sql::new("select * from \"userAllowlist\"");
        if let Some(cursor) = options.cursor {
            sql.filter().push("\"id\" > ").bind(cursor);
        }
        sql.push(" order by \"id\" asc").limit(options.limit + 1.0);
        let rows = self.db.run(&sql).await?.collect()?;
        to_cursor_page(rows, options.limit, "id", |entry: &UserAllowlist| entry.id.clone())
    }

    pub async fn get_by_email(&self, email: &str) -> Result<Option<UserAllowlist>> {
        self.db.query("select * from \"userAllowlist\" where \"email\" = $1", &[email.into()]).await?.take_first()
    }

    pub async fn oldest_staged(&self, count: f64) -> Result<Vec<UserAllowlist>> {
        let sql = "select * from \"userAllowlist\" where \"invited\" = $1 order by \"createdAt\" asc limit $2";
        self.db.query(sql, &[false.into(), count.into()]).await?.collect()
    }

    pub async fn count_invites(&self) -> Result<Vec<InviteCount>> {
        let sql = "select case when \"discordUserId\" is not null then $1 \
             when \"inviteEmailSentAt\" is not null then $2 else $3 end as \"source\", \
             case when \"inviteUsed\" = $4 then $5 when \"invited\" = $6 then $7 else $8 end as \"state\", \
             count(*) as \"count\" from \"userAllowlist\" group by \"source\", \"state\"";
        let params = db::params!["discord", "email", "other", true, "used", true, "invited", "staged"];
        let rows: Vec<InviteCountRow> = self.db.query(sql, &params).await?.collect()?;
        let counted = |InviteCountRow { source, state, count }| InviteCount { source, state, count: to_number(&count) };
        Ok(rows.into_iter().map(counted).collect())
    }

    pub async fn mark_used(&self, id: &str) -> Result<Option<AllowlistEntryId>> {
        self.db.in_transaction(async |transaction| consume(&transaction, "id", id).await).await
    }

    pub async fn consume_invite_code(&self, invite_code: &str) -> Result<Option<AllowlistEntryId>> {
        self.db.in_transaction(async |transaction| consume(&transaction, "inviteCode", invite_code).await).await
    }

    pub async fn update(&self, id: &str, entry: AllowlistEntryUpdate) -> Result<UserAllowlist> {
        let mut sql = Sql::update("userAllowlist", |columns| {
            columns.set_defined("email", entry.email.defined());
            columns.set_defined("invited", entry.invited.defined());
            columns.set_defined("inviteEmailSentAt", entry.invite_email_sent_at.defined());
        });
        sql.filter_eq("id", id).push(" returning *");
        self.db.run(&sql).await?.take_first_or_throw()
    }

    pub async fn delete_by_email(&self, email: &str) -> Result<Option<AllowlistEntryId>> {
        let sql = "delete from \"userAllowlist\" where \"email\" = $1 returning \"id\"";
        self.db.query(sql, &[email.into()]).await?.take_first()
    }
}

async fn consume(transaction: &Db, field: &str, value: &str) -> Result<Option<AllowlistEntryId>> {
    let find = format!("select * from \"userAllowlist\" where \"{field}\" = $1");
    let Some(entry) = transaction.query(&find, &[value.into()]).await?.take_first::<UserAllowlist>()? else {
        return Ok(None);
    };
    for lock in [&entry.discord_user_id, &entry.batch_id].into_iter().flatten().filter(|lock| !lock.is_empty()) {
        transaction.xact_lock(lock).await?;
    }
    let mark = format!(
        "update \"userAllowlist\" set \"inviteUsed\" = $1, \"inviteUsedAt\" = clock_timestamp() \
         where \"id\" = $2 and \"{field}\" = $3 and \"inviteUsed\" = $4 and (\"batchId\" is null \
         or exists (select \"id\" from \"discordLinkRequests\" \
         where \"allowlistId\" = \"userAllowlist\".\"id\" and \"expiresAt\" > clock_timestamp())) returning \"id\""
    );
    let params = [true.into(), entry.id.into(), value.into(), false.into()];
    let consumed: Option<AllowlistEntryId> = transaction.query(&mark, &params).await?.take_first()?;
    if let Some(AllowlistEntryId { id }) = &consumed {
        let forget = "delete from \"discordLinkRequests\" where \"allowlistId\" = $1";
        transaction.query(forget, &[id.into()]).await?;
    }
    Ok(consumed)
}
