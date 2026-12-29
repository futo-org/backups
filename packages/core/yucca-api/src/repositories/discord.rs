use component::{Ctx, Maybe, Model, Rest, Result, Row, component};
use db::{Db, FromRow, Sql, SqlParam};
use futures::future::join_all;
use js_compat::{JsDate, to_number};

use super::discord_link::{lock_link, replace_link};
use crate::env::Env;
use crate::schema::tables::discord_invite_batch::DiscordInviteBatch;
use crate::schema::tables::discord_link::DiscordLink;
use crate::schema::tables::discord_link_request::DiscordLinkRequest;
use crate::schema::tables::discord_ticket::DiscordTicket;
use crate::schema::tables::user_allowlist::UserAllowlist;

const TICKET_GRANT_PREFIX: &str = "discord-ticket:";
const TICKET_GRANTS: &str = "discord-ticket:%";
const TICKET_GRANT_REASON: &str = "Turned on from a Discord support ticket until it closes";

#[derive(Clone, Debug, Model)]
pub struct NewDiscordLinkRequest {
    pub code: String,
    pub discord_user_id: String,
    pub discord_username: String,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Default, Model)]
pub struct NewDiscordInviteBatch {
    pub guild_id: String,
    pub channel_id: String,
    pub message_id: Maybe<String>,
    pub max_claims: f64,
    pub created_by_discord_user_id: String,
}

#[derive(Clone, Debug, Default, Model)]
pub struct NewDiscordTicket {
    pub thread_id: String,
    pub staff_thread_id: Maybe<String>,
    pub freshdesk_ticket_id: String,
    pub discord_user_id: String,
    pub user_id: Maybe<String>,
    pub last_mirrored_message_id: Maybe<String>,
    pub last_staff_mirrored_message_id: Maybe<String>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct DiscordTicketUpdate {
    pub email_subscribed: Maybe<bool>,
    pub last_mirrored_message_id: Maybe<String>,
    pub last_staff_mirrored_message_id: Maybe<String>,
    pub last_freshdesk_conversation_id: Maybe<String>,
    pub closed_at: Maybe<JsDate>,
}

#[derive(Clone, Debug, Model)]
pub struct InviteRequest {
    pub code: String,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model)]
#[model(tag = "status")]
pub enum InviteClaimResult {
    Linked,
    Used,
    UnknownBatch,
    Exhausted,
    Cancelled,
    Ok { request: Box<DiscordLinkRequest>, remaining: Option<f64> },
}

#[derive(Clone, Debug, Model)]
pub struct DiscordInviteBatchStatus {
    pub id: String,
    pub guild_id: String,
    pub channel_id: String,
    pub message_id: Option<String>,
    pub max_claims: f64,
    pub created_by_discord_user_id: String,
    pub created_at: JsDate,
    pub cancelled_at: Option<JsDate>,
    pub remaining: f64,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct DiscordUserSummary {
    pub id: String,
    pub name: String,
    pub email: String,
    pub created_at: JsDate,
    pub connection_count: Option<String>,
    pub repository_count: Option<String>,
    pub last_seen_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Row)]
struct InviteReservation {
    discord_user_id: String,
    allowlist_id: Option<String>,
    batch_id: Option<String>,
}

#[derive(Row)]
struct Id {
    id: String,
}

#[derive(Row)]
struct BatchId {
    batch_id: Option<String>,
}

#[derive(Row)]
struct UserId {
    user_id: String,
}

#[derive(Row)]
struct ThreadId {
    thread_id: String,
}

#[derive(Row)]
struct DiscordUserId {
    discord_user_id: String,
}

#[derive(Row)]
struct FlagOverride {
    value: bool,
    set_by: String,
}

#[derive(Row)]
struct Claimed {
    claimed: String,
}

impl DiscordInviteBatchStatus {
    fn new(batch: DiscordInviteBatch, remaining: f64) -> Self {
        Self {
            id: batch.id,
            guild_id: batch.guild_id,
            channel_id: batch.channel_id,
            message_id: batch.message_id,
            max_claims: batch.max_claims,
            created_by_discord_user_id: batch.created_by_discord_user_id,
            created_at: batch.created_at,
            cancelled_at: batch.cancelled_at,
            remaining,
            rest: batch.rest,
        }
    }
}

struct Claimant<'a> {
    discord_user_id: &'a str,
    discord_username: &'a str,
    batch_id: Option<&'a str>,
    invite_code: &'a str,
}

enum Capacity {
    Refused(InviteClaimResult),
    Remaining(Option<f64>),
}

#[component]
pub struct DiscordRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl DiscordRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create_request(&self, request: NewDiscordLinkRequest) -> Result<DiscordLinkRequest> {
        let mut sql = Sql::insert_into("discordLinkRequests", |columns| {
            columns.set("code", request.code);
            columns.set("discordUserId", request.discord_user_id);
            columns.set("discordUsername", request.discord_username);
            columns.set("expiresAt", request.expires_at);
        });
        sql.push(" returning *");
        DiscordLinkRequest::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn get_request_by_code(&self, code: &str) -> Result<Option<DiscordLinkRequest>> {
        find(&self.db, "select * from \"discordLinkRequests\" where \"code\" = $1", &[code.into()]).await
    }

    pub async fn delete_expired_requests(&self) -> Result<()> {
        let sql = "delete from \"discordLinkRequests\" where \"expiresAt\" < $1";
        self.db.query(sql, &[self.ctx.now().into()]).await.map(|_| ())
    }

    pub async fn consume_invite_request(&self, code: &str) -> Result<Option<DiscordLinkRequest>> {
        self.db
            .in_transaction(async |trx| {
                let Some(reservation) = find_reservation(&trx, code).await? else { return Ok(None) };
                let Some(allowlist_id) = reservation.allowlist_id.filter(|id| !id.is_empty()) else { return Ok(None) };
                trx.xact_lock(&reservation.discord_user_id).await?;
                if let Some(batch_id) = reservation.batch_id.filter(|id| !id.is_empty()) {
                    trx.xact_lock(&batch_id).await?;
                }
                let consume = "delete from \"discordLinkRequests\" where \"code\" = $1 \
                     and \"expiresAt\" > clock_timestamp() returning *";
                let Some(consumed) = find(&trx, consume, &[code.into()]).await? else { return Ok(None) };
                let mark_used = "update \"userAllowlist\" set \"inviteUsed\" = $1, \
                     \"inviteUsedAt\" = clock_timestamp() where \"id\" = $2 and \"inviteUsed\" = $3 returning \"id\"";
                let entry: Option<Id> =
                    find(&trx, mark_used, &[true.into(), allowlist_id.into(), false.into()]).await?;
                let Some(entry) = entry else { return Ok(None) };
                delete_requests_of(&trx, &entry.id).await?;
                Ok(Some(consumed))
            })
            .await
    }

    pub async fn get_link_by_discord_user_id(&self, discord_user_id: &str) -> Result<Option<DiscordLink>> {
        let sql = "select * from \"discordLinks\" where \"discordUserId\" = $1";
        find(&self.db, sql, &[discord_user_id.into()]).await
    }

    pub async fn get_link_by_user_id(&self, user_id: &str) -> Result<Option<DiscordLink>> {
        find(&self.db, "select * from \"discordLinks\" where \"userId\" = $1", &[user_id.into()]).await
    }

    #[js(null)]
    pub async fn link(
        &self,
        request_id: &str,
        user_id: &str,
        discord_user_id: &str,
        discord_username: &str,
    ) -> Result<Option<DiscordLink>> {
        self.db
            .in_transaction_retrying_deadlocks(async |trx| {
                lock_link(&trx, user_id, discord_user_id).await?;
                let consume = "delete from \"discordLinkRequests\" where \"id\" = $1 and \"allowlistId\" is null \
                     and \"expiresAt\" > $2 returning \"id\"";
                if trx.query(consume, &[request_id.into(), self.ctx.now().into()]).await?.first().is_none() {
                    return Ok(None);
                }
                replace_link(&trx, user_id, discord_user_id, discord_username).await.map(Some)
            })
            .await
    }

    pub async fn link_direct(
        &self,
        user_id: &str,
        discord_user_id: &str,
        discord_username: &str,
    ) -> Result<DiscordLink> {
        self.db
            .in_transaction_retrying_deadlocks(async |trx| {
                lock_link(&trx, user_id, discord_user_id).await?;
                replace_link(&trx, user_id, discord_user_id, discord_username).await
            })
            .await
    }

    pub async fn update_username(&self, discord_user_id: &str, discord_username: &str) -> Result<bool> {
        let sql = "update \"discordLinks\" set \"discordUsername\" = $1 where \"discordUserId\" = $2 returning \"id\"";
        Ok(self.db.query(sql, &[discord_username.into(), discord_user_id.into()]).await?.first().is_some())
    }

    pub async fn create_batch(&self, batch: NewDiscordInviteBatch) -> Result<DiscordInviteBatch> {
        let mut sql = Sql::insert_into("discordInviteBatches", |columns| {
            columns.set("guildId", batch.guild_id);
            columns.set("channelId", batch.channel_id);
            columns.set_defined("messageId", batch.message_id.defined());
            columns.set("maxClaims", batch.max_claims);
            columns.set("createdByDiscordUserId", batch.created_by_discord_user_id);
        });
        sql.push(" returning *");
        DiscordInviteBatch::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn set_batch_message(&self, batch_id: &str, message_id: &str) -> Result<bool> {
        let sql = "update \"discordInviteBatches\" set \"messageId\" = $1 where \"id\" = $2 returning \"id\"";
        Ok(self.db.query(sql, &[message_id.into(), batch_id.into()]).await?.first().is_some())
    }

    pub async fn claim_invite(
        &self,
        discord_user_id: &str,
        discord_username: &str,
        #[js(null)] batch_id: Option<&str>,
        invite_code: &str,
        request: InviteRequest,
    ) -> Result<InviteClaimResult> {
        let claimant = Claimant { discord_user_id, discord_username, batch_id, invite_code };
        self.db.in_transaction(async |trx| self.claim(&trx, &claimant, request).await).await
    }

    async fn claim(&self, trx: &Db, claimant: &Claimant<'_>, request: InviteRequest) -> Result<InviteClaimResult> {
        let discord_user_id = claimant.discord_user_id;
        trx.xact_lock(discord_user_id).await?;
        let previous = "select \"batchId\" from \"userAllowlist\" where \"discordUserId\" = $1";
        let previous: Option<BatchId> = find(trx, previous, &[discord_user_id.into()]).await?;
        let batch_ids = lock_order(claimant.batch_id, previous.and_then(|previous| previous.batch_id));
        for id in &batch_ids {
            trx.xact_lock(id).await?;
            self.recycle_expired_invites(trx, id).await?;
        }
        let linked = "select \"id\" from \"discordLinks\" where \"discordUserId\" = $1";
        if trx.query(linked, &[discord_user_id.into()]).await?.first().is_some() {
            return Ok(InviteClaimResult::Linked);
        }
        let existing = "select * from \"userAllowlist\" where \"discordUserId\" = $1";
        let existing: Option<UserAllowlist> = find(trx, existing, &[discord_user_id.into()]).await?;
        if existing.as_ref().is_some_and(|entry| entry.invite_used) {
            return Ok(InviteClaimResult::Used);
        }
        let remaining = match check_capacity(trx, &batch_ids, claimant.batch_id, existing.as_ref()).await? {
            Capacity::Refused(refusal) => return Ok(refusal),
            Capacity::Remaining(remaining) => remaining,
        };
        let entry_id = match existing {
            Some(entry) => entry.id,
            None => create_invite(trx, claimant).await?.id,
        };
        delete_requests_of(trx, &entry_id).await?;
        let request = reserve_invite(trx, claimant, request, entry_id).await?;
        Ok(InviteClaimResult::Ok { request: Box::new(request), remaining })
    }

    pub async fn list_invite_batches(&self) -> Result<Vec<DiscordInviteBatchStatus>> {
        let sql = "select \"id\" from \"discordInviteBatches\" where \"messageId\" is not null \
             order by \"createdAt\" asc";
        let batches: Vec<Id> = self.db.query(sql, &[]).await?.collect()?;
        let statuses = join_all(batches.iter().map(|batch| self.get_invite_batch(&batch.id))).await;
        statuses.into_iter().filter_map(Result::transpose).collect()
    }

    pub async fn get_invite_batch(&self, batch_id: &str) -> Result<Option<DiscordInviteBatchStatus>> {
        self.db
            .in_transaction(async |trx| {
                trx.xact_lock(batch_id).await?;
                self.recycle_expired_invites(&trx, batch_id).await?;
                let Some(batch) = find_batch(&trx, batch_id).await? else { return Ok(None) };
                let remaining = (batch.max_claims - count_claims(&trx, batch_id).await?).max(0.0);
                Ok(Some(DiscordInviteBatchStatus::new(batch, remaining)))
            })
            .await
    }

    async fn recycle_expired_invites(&self, db: &Db, batch_id: &str) -> Result<()> {
        const RECYCLE: &str = "delete from \"userAllowlist\" where \"batchId\" = $1 and \"inviteUsed\" = $2 \
             and not exists (select \"id\" from \"discordLinkRequests\" \
             where \"allowlistId\" = \"userAllowlist\".\"id\" and \"expiresAt\" > clock_timestamp()) \
             and not exists (select \"id\" from \"discordLinks\" \
             where \"discordLinks\".\"discordUserId\" = \"userAllowlist\".\"discordUserId\")";
        if !Env::new(&self.ctx).discord_invite_recycling_enabled() {
            return Ok(());
        }
        db.query(RECYCLE, &[batch_id.into(), false.into()]).await.map(|_| ())
    }

    pub async fn create_ticket(&self, ticket: NewDiscordTicket) -> Result<DiscordTicket> {
        let thread_id = SqlParam::from(ticket.thread_id.as_str());
        let mut create = Sql::insert_into("discordTickets", |columns| {
            columns.set("threadId", ticket.thread_id);
            columns.set_defined("staffThreadId", ticket.staff_thread_id.defined());
            columns.set("freshdeskTicketId", ticket.freshdesk_ticket_id);
            columns.set("discordUserId", ticket.discord_user_id);
            columns.set_defined("userId", ticket.user_id.defined());
            columns.set_defined("lastMirroredMessageId", ticket.last_mirrored_message_id.defined());
            columns.set_defined("lastStaffMirroredMessageId", ticket.last_staff_mirrored_message_id.defined());
        });
        create.push(" on conflict (\"threadId\") do nothing");
        self.db
            .in_transaction(async |trx| {
                trx.run(&create).await?;
                let sql = "select * from \"discordTickets\" where \"threadId\" = $1";
                DiscordTicket::from_row(trx.query(sql, &[thread_id]).await?.first_or_throw()?)
            })
            .await
    }

    pub async fn get_ticket_by_thread(&self, thread_id: &str) -> Result<Option<DiscordTicket>> {
        let sql = "select * from \"discordTickets\" where (\"threadId\" = $1 or \"staffThreadId\" = $2)";
        find(&self.db, sql, &[thread_id.into(), thread_id.into()]).await
    }

    pub async fn get_ticket_by_freshdesk_id(&self, freshdesk_ticket_id: &str) -> Result<Option<DiscordTicket>> {
        let sql = "select * from \"discordTickets\" where \"freshdeskTicketId\" = $1";
        find(&self.db, sql, &[freshdesk_ticket_id.into()]).await
    }

    pub async fn list_open_tickets(&self) -> Result<Vec<DiscordTicket>> {
        let sql = "select * from \"discordTickets\" where \"closedAt\" is null order by \"createdAt\" asc";
        self.db.query(sql, &[]).await?.collect()
    }

    pub async fn update_ticket(&self, id: &str, updates: DiscordTicketUpdate) -> Result<bool> {
        let mut sql = Sql::update("discordTickets", |columns| {
            columns.set_defined("emailSubscribed", updates.email_subscribed.defined());
            columns.set_defined("lastMirroredMessageId", updates.last_mirrored_message_id.defined());
            columns.set_defined("lastStaffMirroredMessageId", updates.last_staff_mirrored_message_id.defined());
            columns.set_defined("lastFreshdeskConversationId", updates.last_freshdesk_conversation_id.defined());
            columns.set_defined("closedAt", updates.closed_at.defined());
        });
        sql.filter_eq("id", id).push("::uuid returning \"id\"");
        Ok(self.db.run(&sql).await?.first().is_some())
    }

    pub async fn grant_ticket_feature(&self, thread_id: &str, user_id: &str, flag: &str) -> Result<bool> {
        self.db
            .in_transaction(async |trx| {
                lock_ticket_grants(&trx, user_id, flag).await?;
                let existing = "select \"value\", \"setBy\" from \"userFeatureFlagOverride\" \
                     where \"userId\" = $1 and \"flag\" = $2 for update";
                let existing: Option<FlagOverride> = find(&trx, existing, &[user_id.into(), flag.into()]).await?;
                let is_ticket_owned =
                    existing.as_ref().is_some_and(|existing| existing.set_by.starts_with(TICKET_GRANT_PREFIX));
                if !is_ticket_owned {
                    if existing.is_some_and(|existing| existing.value) {
                        return Ok(false);
                    }
                    let forget = "delete from \"discordTicketFeatureGrants\" where \"userId\" = $1 and \"flag\" = $2";
                    trx.query(forget, &[user_id.into(), flag.into()]).await?;
                }
                if !self.override_flag(&trx, thread_id, user_id, flag).await? {
                    return Ok(false);
                }
                let grant = "insert into \"discordTicketFeatureGrants\" (\"threadId\", \"userId\", \"flag\") \
                     values ($1, $2, $3) on conflict (\"threadId\", \"userId\", \"flag\") do nothing";
                trx.query(grant, &[thread_id.into(), user_id.into(), flag.into()]).await?;
                Ok(true)
            })
            .await
    }

    async fn override_flag(&self, trx: &Db, thread_id: &str, user_id: &str, flag: &str) -> Result<bool> {
        const OVERRIDE: &str = "insert into \"userFeatureFlagOverride\" \
             (\"userId\", \"flag\", \"value\", \"setBy\", \"reason\") values ($1, $2, $3, $4, $5) \
             on conflict (\"userId\", \"flag\") do update set \"value\" = $6, \"setBy\" = $7, \"reason\" = $8, \
             \"updatedAt\" = $9 where (\"userFeatureFlagOverride\".\"value\" = $10 \
             or \"userFeatureFlagOverride\".\"setBy\" like $11) returning \"id\"";
        let set_by = SqlParam::from(format!("{TICKET_GRANT_PREFIX}{thread_id}"));
        let params = [
            user_id.into(),
            flag.into(),
            true.into(),
            set_by.clone(),
            TICKET_GRANT_REASON.into(),
            true.into(),
            set_by,
            TICKET_GRANT_REASON.into(),
            self.ctx.now().into(),
            false.into(),
            TICKET_GRANTS.into(),
        ];
        Ok(trx.query(OVERRIDE, &params).await?.first().is_some())
    }

    pub async fn list_ungranted_testers(&self) -> Result<Vec<String>> {
        const UNGRANTED: &str = "select \"discordLinks\".\"discordUserId\" from \"discordLinks\" \
             inner join \"users\" on \"users\".\"id\" = \"discordLinks\".\"userId\" \
             where \"discordLinks\".\"testerRoleGrantedAt\" is null and \"users\".\"disabled\" = $1 \
             and exists (select from \"testingGroupMembers\" \
             inner join \"testingGroups\" on \"testingGroups\".\"id\" = \"testingGroupMembers\".\"testingGroupId\" \
             where \"testingGroupMembers\".\"userId\" = \"discordLinks\".\"userId\" \
             and \"testingGroups\".\"discordTesterRole\" = $2) order by \"discordLinks\".\"discordUserId\"";
        self.list_testers(UNGRANTED, &[false.into(), true.into()]).await
    }

    pub async fn list_unwelcomed_testers(&self) -> Result<Vec<String>> {
        const UNWELCOMED: &str = "select \"discordLinks\".\"discordUserId\" from \"discordLinks\" \
             inner join \"users\" on \"users\".\"id\" = \"discordLinks\".\"userId\" \
             where \"discordLinks\".\"testerRoleGrantedAt\" is not null \
             and \"discordLinks\".\"testerWelcomedAt\" is null and \"users\".\"disabled\" = $1 \
             order by \"discordLinks\".\"discordUserId\"";
        self.list_testers(UNWELCOMED, &[false.into()]).await
    }

    async fn list_testers(&self, sql: &str, params: &[SqlParam]) -> Result<Vec<String>> {
        let testers: Vec<DiscordUserId> = self.db.query(sql, params).await?.collect()?;
        Ok(testers.into_iter().map(|tester| tester.discord_user_id).collect())
    }

    pub async fn mark_tester_role_granted(&self, discord_user_id: &str, needs_welcome: bool) -> Result<()> {
        let now = self.ctx.now();
        let sql = "update \"discordLinks\" set \"testerRoleGrantedAt\" = $1, \"testerWelcomedAt\" = $2 \
             where \"discordUserId\" = $3 and \"testerRoleGrantedAt\" is null";
        let welcomed_at = (!needs_welcome).then_some(now);
        self.db.query(sql, &[now.into(), welcomed_at.into(), discord_user_id.into()]).await.map(|_| ())
    }

    pub async fn mark_tester_welcomed(&self, discord_user_id: &str) -> Result<()> {
        let sql = "update \"discordLinks\" set \"testerWelcomedAt\" = $1 where \"discordUserId\" = $2 \
             and \"testerRoleGrantedAt\" is not null and \"testerWelcomedAt\" is null";
        self.db.query(sql, &[self.ctx.now().into(), discord_user_id.into()]).await.map(|_| ())
    }

    pub async fn list_ticket_feature_grants(&self, flag: &str) -> Result<Vec<String>> {
        let sql = "select distinct \"threadId\" from \"discordTicketFeatureGrants\" where \"flag\" = $1";
        let grants: Vec<ThreadId> = self.db.query(sql, &[flag.into()]).await?.collect()?;
        Ok(grants.into_iter().map(|grant| grant.thread_id).collect())
    }

    pub async fn revoke_ticket_feature(&self, thread_id: &str, flag: &str) -> Result<()> {
        let sql = "select \"userId\" from \"discordTicketFeatureGrants\" where \"threadId\" = $1 and \"flag\" = $2";
        let grants: Vec<UserId> = self.db.query(sql, &[thread_id.into(), flag.into()]).await?.collect()?;
        for UserId { user_id } in &grants {
            self.db.in_transaction(async |trx| self.revoke_grant(&trx, thread_id, user_id, flag).await).await?;
        }
        Ok(())
    }

    async fn revoke_grant(&self, trx: &Db, thread_id: &str, user_id: &str, flag: &str) -> Result<()> {
        lock_ticket_grants(trx, user_id, flag).await?;
        let revoke = "delete from \"discordTicketFeatureGrants\" \
             where \"threadId\" = $1 and \"userId\" = $2 and \"flag\" = $3";
        trx.query(revoke, &[thread_id.into(), user_id.into(), flag.into()]).await?;
        let remaining = "select \"threadId\" from \"discordTicketFeatureGrants\" \
             where \"userId\" = $1 and \"flag\" = $2 order by \"createdAt\" desc";
        let remaining: Option<ThreadId> = find(trx, remaining, &[user_id.into(), flag.into()]).await?;
        let Some(remaining) = remaining else {
            let switch_off = "delete from \"userFeatureFlagOverride\" \
                 where \"userId\" = $1 and \"flag\" = $2 and \"setBy\" like $3";
            return trx.query(switch_off, &[user_id.into(), flag.into(), TICKET_GRANTS.into()]).await.map(|_| ());
        };
        let hand_over = "update \"userFeatureFlagOverride\" set \"setBy\" = $1, \"updatedAt\" = $2 \
             where \"userId\" = $3 and \"flag\" = $4 and \"setBy\" = $5";
        let set_by = |thread_id: &str| SqlParam::from(format!("{TICKET_GRANT_PREFIX}{thread_id}"));
        let params =
            [set_by(&remaining.thread_id), self.ctx.now().into(), user_id.into(), flag.into(), set_by(thread_id)];
        trx.query(hand_over, &params).await.map(|_| ())
    }

    pub async fn get_user_summary(&self, user_id: &str) -> Result<Option<DiscordUserSummary>> {
        const SUMMARY: &str = "select \"users\".\"id\", \"users\".\"name\", \"users\".\"email\", \
             \"users\".\"createdAt\", (select count(*) as \"count\" from \"connections\" \
             where \"connections\".\"userId\" = \"users\".\"id\") as \"connectionCount\", \
             (select count(*) as \"count\" from \"repositories\" \
             where \"repositories\".\"userId\" = \"users\".\"id\") as \"repositoryCount\", \
             (select max(\"connections\".\"lastSeenAt\") as \"max\" from \"connections\" \
             where \"connections\".\"userId\" = \"users\".\"id\") as \"lastSeenAt\" \
             from \"users\" where \"users\".\"id\" = $1";
        find(&self.db, SUMMARY, &[user_id.into()]).await
    }
}

async fn find<T: FromRow>(db: &Db, sql: &str, params: &[SqlParam]) -> Result<Option<T>> {
    db.query(sql, params).await?.first().map(T::from_row).transpose()
}

async fn find_reservation(trx: &Db, code: &str) -> Result<Option<InviteReservation>> {
    let sql = "select \"discordLinkRequests\".*, \"userAllowlist\".\"batchId\" from \"discordLinkRequests\" \
         inner join \"userAllowlist\" on \"userAllowlist\".\"id\" = \"discordLinkRequests\".\"allowlistId\" \
         where \"discordLinkRequests\".\"code\" = $1";
    find(trx, sql, &[code.into()]).await
}

async fn find_batch(trx: &Db, id: &str) -> Result<Option<DiscordInviteBatch>> {
    find(trx, "select * from \"discordInviteBatches\" where \"id\" = $1", &[id.into()]).await
}

async fn count_claims(trx: &Db, batch_id: &str) -> Result<f64> {
    let sql = "select count(*) as \"claimed\" from \"userAllowlist\" where \"batchId\" = $1";
    let counted = Claimed::from_row(trx.query(sql, &[batch_id.into()]).await?.first_or_throw()?)?;
    Ok(to_number(&counted.claimed))
}

async fn delete_requests_of(trx: &Db, allowlist_id: &str) -> Result<()> {
    let sql = "delete from \"discordLinkRequests\" where \"allowlistId\" = $1";
    trx.query(sql, &[allowlist_id.into()]).await.map(|_| ())
}

async fn lock_ticket_grants(trx: &Db, user_id: &str, flag: &str) -> Result<()> {
    trx.xact_lock(&format!("{TICKET_GRANT_PREFIX}{flag}:{user_id}")).await
}

fn lock_order(requested: Option<&str>, previous: Option<String>) -> Vec<String> {
    let mut ids: Vec<_> = requested.map(str::to_owned).into_iter().chain(previous).collect();
    ids.sort_by(|left, right| left.encode_utf16().cmp(right.encode_utf16()));
    ids.dedup();
    ids
}

async fn check_capacity(
    trx: &Db,
    batch_ids: &[String],
    requested: Option<&str>,
    existing: Option<&UserAllowlist>,
) -> Result<Capacity> {
    let mut remaining = None;
    for id in batch_ids {
        let is_requested = Some(id.as_str()) == requested;
        if !is_requested && existing.and_then(|entry| entry.batch_id.as_ref()) != Some(id) {
            continue;
        }
        let Some(batch) = find_batch(trx, id).await? else {
            return Ok(Capacity::Refused(InviteClaimResult::UnknownBatch));
        };
        if batch.cancelled_at.is_some() {
            return Ok(Capacity::Refused(InviteClaimResult::Cancelled));
        }
        let claimed = count_claims(trx, id).await?;
        if !is_requested {
            continue;
        }
        if existing.is_none() && claimed >= batch.max_claims {
            return Ok(Capacity::Refused(InviteClaimResult::Exhausted));
        }
        let own_claim = if existing.is_some() { 0.0 } else { 1.0 };
        remaining = Some((batch.max_claims - claimed - own_claim).max(0.0));
    }
    Ok(Capacity::Remaining(remaining))
}

async fn create_invite(trx: &Db, claimant: &Claimant<'_>) -> Result<UserAllowlist> {
    let sql = "insert into \"userAllowlist\" \
         (\"inviteCode\", \"invited\", \"discordUserId\", \"discordUsername\", \"batchId\") \
         values ($1, $2, $3, $4, $5) returning *";
    let params = [
        claimant.invite_code.into(),
        true.into(),
        claimant.discord_user_id.into(),
        claimant.discord_username.into(),
        claimant.batch_id.into(),
    ];
    UserAllowlist::from_row(trx.query(sql, &params).await?.first_or_throw()?)
}

async fn reserve_invite(
    trx: &Db,
    claimant: &Claimant<'_>,
    request: InviteRequest,
    allowlist_id: String,
) -> Result<DiscordLinkRequest> {
    let sql = "insert into \"discordLinkRequests\" \
         (\"code\", \"expiresAt\", \"discordUserId\", \"discordUsername\", \"allowlistId\") \
         values ($1, $2, $3, $4, $5) returning *";
    let params = [
        request.code.into(),
        request.expires_at.into(),
        claimant.discord_user_id.into(),
        claimant.discord_username.into(),
        allowlist_id.into(),
    ];
    DiscordLinkRequest::from_row(trx.query(sql, &params).await?.first_or_throw()?)
}
