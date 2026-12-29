use component::{Ctx, Model, Rest, Result, Row, component};
use db::{Db, FromRow, Sql};
use js_compat::JsDate;

use crate::schema::tables::user_allowlist::UserAllowlist;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum ClaimDeletion {
    Deleted,
    Linked,
    Used,
}

#[derive(Clone, Debug, Model, Row)]
pub struct DiscordInviteBatchCounts {
    pub id: String,
    pub guild_id: String,
    pub channel_id: String,
    pub message_id: Option<String>,
    pub max_claims: f64,
    pub created_by_discord_user_id: String,
    pub created_at: JsDate,
    pub cancelled_at: Option<JsDate>,
    pub claimed: String,
    pub used: String,
    #[model(rest)]
    pub rest: Rest,
}

#[component]
pub struct DiscordInviteRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl DiscordInviteRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn list_claims(&self) -> Result<Vec<UserAllowlist>> {
        let sql = "select * from \"userAllowlist\" where \"discordUserId\" is not null order by \"createdAt\" desc";
        self.db.query(sql, &[]).await?.collect()
    }

    pub async fn get_claim(&self, discord_user_id: &str) -> Result<Option<UserAllowlist>> {
        let sql = "select * from \"userAllowlist\" where \"discordUserId\" = $1";
        self.db.query(sql, &[discord_user_id.into()]).await?.first().map(UserAllowlist::from_row).transpose()
    }

    pub async fn delete_claim(&self, id: &str, discord_user_id: &str) -> Result<ClaimDeletion> {
        self.db
            .transaction(async |trx| {
                // Linking holds this lock, so an in-flight redemption, whose link row lands before the invite is
                // marked as used, cannot be missed here.
                trx.xact_lock(discord_user_id).await?;
                let link = "select \"id\" from \"discordLinks\" where \"discordUserId\" = $1";
                if trx.query(link, &[discord_user_id.into()]).await?.first().is_some() {
                    return Ok(ClaimDeletion::Linked);
                }
                let delete =
                    "delete from \"userAllowlist\" where \"id\" = $1::uuid and \"inviteUsed\" = $2 returning \"id\"";
                let deleted = trx.query(delete, &[id.into(), false.into()]).await?.first();
                Ok(if deleted.is_some() { ClaimDeletion::Deleted } else { ClaimDeletion::Used })
            })
            .await
    }

    pub async fn list_batches(&self) -> Result<Vec<DiscordInviteBatchCounts>> {
        self.db.run(&batches_with_counts(None)).await?.collect()
    }

    pub async fn get_batch(&self, id: &str) -> Result<Option<DiscordInviteBatchCounts>> {
        let batches = self.db.run(&batches_with_counts(Some(id))).await?;
        batches.first().map(DiscordInviteBatchCounts::from_row).transpose()
    }

    pub async fn cancel_batch(&self, id: &str, revoke_unused: bool) -> Result<f64> {
        self.db
            .transaction(async |trx| {
                // Claims hold this lock, so none can slip in after the cancellation and the sweep of unused ones.
                trx.xact_lock(id).await?;
                let cancel = "update \"discordInviteBatches\" set \"cancelledAt\" = $1 \
                     where \"id\" = $2::uuid and \"cancelledAt\" is null";
                trx.query(cancel, &[self.ctx.now().into(), id.into()]).await?;
                if !revoke_unused {
                    return Ok(0.0);
                }
                let revoke = "delete from \"userAllowlist\" where \"batchId\" = $1::uuid and \"inviteUsed\" = $2 \
                     and \"discordUserId\" is not null returning \"id\"";
                Ok(trx.query(revoke, &[id.into(), false.into()]).await?.rows.len() as f64)
            })
            .await
    }
}

fn batches_with_counts(id: Option<&str>) -> Sql {
    let mut sql = Sql::new(
        "select \"discordInviteBatches\".*, count(\"userAllowlist\".\"id\") as \"claimed\", \
         count(\"userAllowlist\".\"id\") filter(where \"userAllowlist\".\"inviteUsed\" = ",
    );
    sql.bind(true).push(
        ") as \"used\" from \"discordInviteBatches\" \
         left join \"userAllowlist\" on \"userAllowlist\".\"batchId\" = \"discordInviteBatches\".\"id\"",
    );
    if let Some(id) = id {
        sql.filter_eq("discordInviteBatches.id", id).push("::uuid");
    }
    sql.push(" group by \"discordInviteBatches\".\"id\" order by \"discordInviteBatches\".\"createdAt\" desc");
    sql
}
