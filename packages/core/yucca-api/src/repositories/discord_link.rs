use component::{Ctx, Result, component};
use db::{Db, FromRow};

use crate::schema::tables::discord_link::DiscordLink;

#[component]
pub struct DiscordLinkRepository {
    #[allow(dead_code)]
    ctx: Ctx,
    db: Db,
}

/// Locks both sides of a link in one order, whoever asks first.
pub(super) async fn lock_link(trx: &Db, user_id: &str, discord_user_id: &str) -> Result<()> {
    const LOCK: &str = "SELECT pg_advisory_xact_lock(least(hashtext($1), hashtext($2))),\n                       \
         pg_advisory_xact_lock(greatest(hashtext($3), hashtext($4)))";
    let sides = [user_id, discord_user_id, user_id, discord_user_id];
    trx.query(LOCK, &sides.map(Into::into)).await.map(|_| ())
}

pub(super) async fn replace_link(
    trx: &Db,
    user_id: &str,
    discord_user_id: &str,
    discord_username: &str,
) -> Result<DiscordLink> {
    let unlink = "delete from \"discordLinks\" where (\"userId\" = $1 or \"discordUserId\" = $2)";
    trx.query(unlink, &[user_id.into(), discord_user_id.into()]).await?;
    let link = "insert into \"discordLinks\" (\"userId\", \"discordUserId\", \"discordUsername\") \
         values ($1, $2, $3) returning *";
    let linked = trx.query(link, &[user_id.into(), discord_user_id.into(), discord_username.into()]).await?;
    DiscordLink::from_row(linked.first_or_throw()?)
}

#[component]
impl DiscordLinkRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn get_by_user_id(&self, user_id: &str) -> Result<Option<DiscordLink>> {
        let sql = "select * from \"discordLinks\" where \"userId\" = $1";
        self.db.query(sql, &[user_id.into()]).await?.first().map(DiscordLink::from_row).transpose()
    }

    pub async fn link(&self, user_id: &str, discord_user_id: &str, discord_username: &str) -> Result<DiscordLink> {
        self.db
            .transaction(async |trx| {
                lock_link(&trx, user_id, discord_user_id).await?;
                replace_link(&trx, user_id, discord_user_id, discord_username).await
            })
            .await
    }

    pub async fn unlink(&self, user_id: &str) -> Result<bool> {
        self.db
            .transaction(async |trx| {
                trx.xact_lock(user_id).await?;
                let sql = "delete from \"discordLinks\" where \"userId\" = $1 returning \"id\"";
                Ok(trx.query(sql, &[user_id.into()]).await?.first().is_some())
            })
            .await
    }
}
