use component::{Ctx, Maybe, Model, Rest, Result, Row, component};
use db::{Db, Sql};
use js_compat::{JsDate, to_number};

const WITH_USES: &str = "select \"inviteCodes\".*, count(\"inviteCodeRedemptions\".\"id\") as \"uses\" \
     from \"inviteCodes\" left join \"inviteCodeRedemptions\" \
     on \"inviteCodeRedemptions\".\"inviteCodeId\" = \"inviteCodes\".\"id\"";

#[derive(Clone, Debug, Default, Model)]
pub struct NewInviteCode {
    pub id: Maybe<String>,
    pub name: String,
    pub code: String,
    pub max_uses: Maybe<f64>,
    pub expires_at: Maybe<JsDate>,
    pub revoked_at: Maybe<JsDate>,
    pub created_at: Maybe<JsDate>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct InviteCodeWithUses {
    pub id: String,
    pub code: String,
    pub name: String,
    pub max_uses: Option<f64>,
    pub expires_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub created_at: JsDate,
    pub uses: String,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct InviteCodeRedeemer {
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model)]
pub struct InviteCodeIdentity {
    pub name: String,
    pub code: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct InviteCodeUsage {
    pub name: String,
    pub max_uses: Option<f64>,
    pub uses: f64,
}

#[derive(Row)]
struct InviteCodeId {
    id: String,
}

#[derive(Row)]
struct UsageRow {
    name: String,
    max_uses: Option<f64>,
    uses: String,
}

#[derive(Row)]
struct ClaimedCode {
    id: String,
    max_uses: Option<f64>,
}

#[derive(Row)]
struct Uses {
    uses: String,
}

#[component]
pub struct InviteCodeRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl InviteCodeRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create(&self, invite_code: NewInviteCode) -> Result<Option<InviteCodeWithUses>> {
        let mut sql = Sql::insert_into("inviteCodes", |columns| {
            columns.set_defined("id", invite_code.id.defined());
            columns.set("name", invite_code.name);
            columns.set("code", invite_code.code);
            columns.set_defined("maxUses", invite_code.max_uses.defined());
            columns.set_defined("expiresAt", invite_code.expires_at.defined());
            columns.set_defined("revokedAt", invite_code.revoked_at.defined());
            columns.set_defined("createdAt", invite_code.created_at.defined());
        });
        sql.push(" returning \"id\"");
        let InviteCodeId { id } = self.db.run(&sql).await?.take_first_or_throw()?;
        self.get(&id).await
    }

    pub async fn list(&self) -> Result<Vec<InviteCodeWithUses>> {
        let sql = format!("{WITH_USES} group by \"inviteCodes\".\"id\" order by \"inviteCodes\".\"createdAt\" desc");
        self.db.query(&sql, &[]).await?.collect()
    }

    pub async fn get(&self, id: &str) -> Result<Option<InviteCodeWithUses>> {
        let sql = format!("{WITH_USES} where \"inviteCodes\".\"id\" = $1::uuid group by \"inviteCodes\".\"id\"");
        self.db.query(&sql, &[id.into()]).await?.take_first()
    }

    pub async fn list_redemptions(&self, invite_code_id: &str) -> Result<Vec<InviteCodeRedeemer>> {
        let sql = "select \"inviteCodeRedemptions\".\"userId\", \"users\".\"email\", \
             \"inviteCodeRedemptions\".\"createdAt\" from \"inviteCodeRedemptions\" \
             left join \"users\" on \"users\".\"id\" = \"inviteCodeRedemptions\".\"userId\" \
             where \"inviteCodeRedemptions\".\"inviteCodeId\" = $1::uuid \
             order by \"inviteCodeRedemptions\".\"createdAt\" desc";
        self.db.query(sql, &[invite_code_id.into()]).await?.collect()
    }

    pub async fn is_taken(&self, identity: InviteCodeIdentity) -> Result<bool> {
        let InviteCodeIdentity { name, code } = identity;
        let as_code = [name.into(), (&code).into()];
        let as_entry = [code.into()];
        let (invite_code, allowlist_entry) = futures::try_join!(
            self.db.query("select \"id\" from \"inviteCodes\" where (\"name\" = $1 or \"code\" = $2)", &as_code),
            self.db.query("select \"id\" from \"userAllowlist\" where \"inviteCode\" = $1", &as_entry),
        )?;
        Ok(invite_code.first().is_some() || allowlist_entry.first().is_some())
    }

    pub async fn revoke(&self, id: &str) -> Result<()> {
        let sql = "update \"inviteCodes\" set \"revokedAt\" = $1 where \"id\" = $2::uuid and \"revokedAt\" is null";
        self.db.query(sql, &[self.ctx.now().into(), id.into()]).await.map(|_| ())
    }

    pub async fn count_uses(&self) -> Result<Vec<InviteCodeUsage>> {
        let sql = "select \"inviteCodes\".\"name\", \"inviteCodes\".\"maxUses\", \
             count(\"inviteCodeRedemptions\".\"id\") as \"uses\" from \"inviteCodes\" \
             left join \"inviteCodeRedemptions\" \
             on \"inviteCodeRedemptions\".\"inviteCodeId\" = \"inviteCodes\".\"id\" group by \"inviteCodes\".\"id\"";
        let rows: Vec<UsageRow> = self.db.query(sql, &[]).await?.collect()?;
        let usage = |UsageRow { name, max_uses, uses }| InviteCodeUsage { name, max_uses, uses: to_number(&uses) };
        Ok(rows.into_iter().map(usage).collect())
    }

    /// The row lock is held until the registration transaction records its redemption, so concurrent sign-ups cannot
    /// overshoot `maxUses`.
    pub async fn claim(&self, code: &str) -> Result<Option<String>> {
        let lock = "select \"id\", \"maxUses\" from \"inviteCodes\" where \"code\" = $1 and \"revokedAt\" is null \
             and (\"expiresAt\" is null or \"expiresAt\" > clock_timestamp()) for update";
        let Some(ClaimedCode { id, max_uses }) = self.db.query(lock, &[code.into()]).await?.take_first()? else {
            return Ok(None);
        };
        if let Some(max_uses) = max_uses {
            let count = "select count(*) as \"uses\" from \"inviteCodeRedemptions\" where \"inviteCodeId\" = $1";
            let Uses { uses } = self.db.query(count, &[(&id).into()]).await?.take_first_or_throw()?;
            if to_number(&uses) >= max_uses {
                return Ok(None);
            }
        }
        Ok(Some(id))
    }

    pub async fn record_redemption(&self, invite_code_id: &str, user_id: &str) -> Result<()> {
        let sql = "insert into \"inviteCodeRedemptions\" (\"inviteCodeId\", \"userId\") values ($1, $2)";
        self.db.query(sql, &[invite_code_id.into(), user_id.into()]).await.map(|_| ())
    }
}
