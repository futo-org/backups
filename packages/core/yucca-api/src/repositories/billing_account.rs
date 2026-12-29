use component::{Callback, Ctx, Error, FromJs, JsMap, JsSet, Model, Rest, Result, Row, ToJs, component};
use db::{Db, FromRow, Sql, SqlParam, params};
use indexmap::IndexSet;
use js_compat::utf16::to_lower_case;
use js_compat::{JsDate, JsValue};

use crate::repositories::connection::{NewAuditEntry, insert_audit_entries};
use crate::schema::tables::billing_account_invite::BillingAccountInvite;
use crate::utils::database::number_in;

const PENDING_WAITS: &str = "from \"billingAccountMemberHistory\" where \"userId\" = ";

#[derive(Clone, Debug, Model, PartialEq, Row)]
pub struct Membership {
    pub billing_account_id: String,
    pub owner_id: String,
}

#[derive(Clone, Copy, Debug, Default, Model, PartialEq)]
pub struct LockOptions {
    #[model(optional)]
    pub for_update: Option<bool>,
}

impl LockOptions {
    pub const FOR_UPDATE: Self = Self { for_update: Some(true) };
}

#[derive(Clone, Debug, Model, Row)]
pub struct AccountMember {
    pub id: String,
    pub name: String,
    pub email: String,
    pub joined_at: JsDate,
    pub billable_bytes: JsValue,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct NewBillingAccountInvite {
    pub billing_account_id: String,
    pub email: String,
    pub token_hash: String,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model, Row)]
pub struct PendingInvite {
    pub id: String,
    pub billing_account_id: String,
    pub email: String,
    pub expires_at: JsDate,
    pub owner_name: String,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Default, Model)]
pub struct InviteFilter {
    #[model(optional)]
    pub id: Option<String>,
    #[model(optional)]
    pub email: Option<String>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct Departure {
    pub left_at: Option<JsDate>,
}

#[component]
pub struct BillingAccountRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl BillingAccountRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn with_transaction(&self, operation: Callback<(BillingAccountRepository,), JsValue>) -> Result<JsValue> {
        let bound = |trx| operation.call((BillingAccountRepository::new(self.ctx.clone(), trx),));
        self.db.in_transaction_retrying_deadlocks(bound).await
    }

    #[js(skip)]
    pub async fn transact<T, F>(&self, operation: impl Fn(Self) -> F + Send + Sync + 'static) -> Result<T>
    where
        T: ToJs + FromJs,
        F: Future<Output = Result<T>> + Send + 'static,
    {
        let operation = Callback::new(move |(accounts,): (Self,)| {
            let work = operation(accounts);
            async move { work.await.map(ToJs::into_js) }
        });
        T::from_js(self.with_transaction(operation).await?)
    }

    pub async fn get_membership(
        &self,
        user_id: &str,
        #[js(optional)] options: Option<LockOptions>,
    ) -> Result<Option<Membership>> {
        let mut sql = Sql::new(
            "select \"billingAccountMembers\".\"billingAccountId\", \"billingAccounts\".\"ownerId\" \
             from \"billingAccountMembers\" inner join \"billingAccounts\" \
             on \"billingAccounts\".\"id\" = \"billingAccountMembers\".\"billingAccountId\"",
        );
        sql.filter_eq("billingAccountMembers.userId", user_id);
        if is_locking(options) {
            sql.push(" for update");
        }
        self.db.run(&sql).await?.first().map(Membership::from_row).transpose()
    }

    pub async fn lock_user(&self, user_id: &str) -> Result<()> {
        self.db.xact_lock(&format!("billing-account:{user_id}")).await
    }

    pub async fn get_or_create_membership(
        &self,
        user_id: &str,
        #[js(optional)] options: Option<LockOptions>,
    ) -> Result<Membership> {
        let user_id = user_id.to_owned();
        let options = Some(options.unwrap_or_default());
        self.transact(move |accounts| {
            let user_id = user_id.clone();
            async move {
                accounts.lock_user(&user_id).await?;
                if let Some(existing) = accounts.get_membership(&user_id, options).await? {
                    return Ok(existing);
                }
                let account = accounts.get_or_create_owned_account(&user_id).await?;
                accounts.move_member(&user_id, &account).await?;
                accounts
                    .get_membership(&user_id, options)
                    .await?
                    .ok_or_else(|| Error::plain(format!("Failed to create a billing account for user {user_id}")))
            }
        })
        .await
    }

    pub async fn lock_accounts(&self, ids: &[String]) -> Result<()> {
        let mut unique: Vec<&String> = ids.iter().collect::<IndexSet<_>>().into_iter().collect();
        unique.sort_by(|left, right| left.encode_utf16().cmp(right.encode_utf16()));
        let mut sql = Sql::new("select \"id\" from \"billingAccounts\"");
        sql.filter_in("id", unique).push(" order by \"id\" for update");
        self.db.run(&sql).await.map(|_| ())
    }

    pub async fn get_members(&self, billing_account_id: &str) -> Result<Vec<AccountMember>> {
        const MEMBERS: &str = "select \"users\".\"id\", \"users\".\"name\", \"users\".\"email\", \
             \"billingAccountMembers\".\"joinedAt\", \
             (select coalesce(sum(\"connectionMetrics\".\"billableBytes\"), 0) as \"sum\" from \"connections\" \
             inner join \"connectionMetrics\" on \"connectionMetrics\".\"connectionId\" = \"connections\".\"id\" \
             where \"connections\".\"userId\" = \"users\".\"id\") as \"billableBytes\" from \"billingAccountMembers\" \
             inner join \"users\" on \"users\".\"id\" = \"billingAccountMembers\".\"userId\" \
             where \"billingAccountMembers\".\"billingAccountId\" = $1 \
             order by \"billingAccountMembers\".\"joinedAt\" asc, \"users\".\"id\" asc";
        self.db.query(MEMBERS, &[billing_account_id.into()]).await?.collect()
    }

    pub async fn count_backups(&self, owner_id: &str) -> Result<f64> {
        const COUNT: &str = "select count(*) as \"count\" from \"repositories\" \
             where (\"repositories\".\"userId\" = $1 or \"repositories\".\"userId\" in \
             (select \"billingAccountMembers\".\"userId\" from \"billingAccountMembers\" \
             inner join \"billingAccounts\" on \"billingAccounts\".\"id\" = \"billingAccountMembers\".\"billingAccountId\" \
             where \"billingAccounts\".\"ownerId\" = $2))";
        let row = self.db.query(COUNT, &[owner_id.into(), owner_id.into()]).await?.first_or_throw()?;
        Ok(number_in(&row, "count"))
    }

    pub async fn sum_billable_bytes(&self, owner_id: &str) -> Result<f64> {
        let usage = self.sum_billable_bytes_by_owner(&[owner_id.to_owned()]).await?;
        Ok(usage.get(owner_id).copied().unwrap_or(0.0))
    }

    pub async fn sum_billable_bytes_for_users(&self, user_ids: &[String]) -> Result<f64> {
        let mut sql = Sql::new(
            "select sum(\"connectionMetrics\".\"billableBytes\") as \"bytes\" from \"connections\" \
             inner join \"connectionMetrics\" on \"connectionMetrics\".\"connectionId\" = \"connections\".\"id\"",
        );
        sql.filter_in("connections.userId", user_ids);
        let row = self.db.run(&sql).await?.first_or_throw()?;
        Ok(number_in(&row, "bytes"))
    }

    pub async fn sum_billable_bytes_by_owner(&self, owner_ids: &[String]) -> Result<JsMap<String, f64>> {
        self.sum_connection_metrics(owner_ids, "billableBytes").await
    }

    async fn sum_connection_metrics(&self, owner_ids: &[String], metric: &str) -> Result<JsMap<String, f64>> {
        if owner_ids.is_empty() {
            return Ok(JsMap::default());
        }
        let mut sql = Sql::new("select \"members\".\"ownerId\" as \"id\", sum(\"connectionMetrics\".");
        sql.ident(metric).push(
            ") as \"bytes\" from (select \"id\" as \"ownerId\", \"id\" as \"userId\" from \"users\" where \"id\" in ",
        );
        sql.bind_list(owner_ids).push(
            " union select \"billingAccounts\".\"ownerId\", \"billingAccountMembers\".\"userId\" \
             from \"billingAccountMembers\" inner join \"billingAccounts\" \
             on \"billingAccounts\".\"id\" = \"billingAccountMembers\".\"billingAccountId\" \
             where \"billingAccounts\".\"ownerId\" in ",
        );
        sql.bind_list(owner_ids).push(
            ") as \"members\" inner join \"connections\" on \"connections\".\"userId\" = \"members\".\"userId\" \
             inner join \"connectionMetrics\" on \"connectionMetrics\".\"connectionId\" = \"connections\".\"id\" \
             group by \"members\".\"ownerId\"",
        );
        let rows = self.db.run(&sql).await?.rows;
        let totals = rows.into_iter().map(|mut row| Ok((text(&mut row, "id")?, number_in(&row, "bytes"))));
        totals.collect::<Result<_>>().map(JsMap)
    }

    pub async fn sum_stored_bytes_by_owner(&self, owner_ids: &[String]) -> Result<JsMap<String, f64>> {
        self.sum_connection_metrics(owner_ids, "sizeBytes").await
    }

    pub async fn sum_stored_bytes(&self, owner_id: &str) -> Result<f64> {
        let usage = self.sum_connection_metrics(&[owner_id.to_owned()], "sizeBytes").await?;
        Ok(usage.get(owner_id).copied().unwrap_or(0.0))
    }

    pub async fn get_family_member_ids(&self) -> Result<JsSet<String>> {
        const MEMBERS: &str = "select \"billingAccountMembers\".\"userId\" from \"billingAccountMembers\" \
             inner join \"billingAccounts\" on \"billingAccounts\".\"id\" = \"billingAccountMembers\".\"billingAccountId\" \
             where \"billingAccounts\".\"ownerId\" != \"billingAccountMembers\".\"userId\"";
        let rows = self.db.query(MEMBERS, &[]).await?.rows;
        rows.into_iter().map(|mut row| text(&mut row, "userId")).collect::<Result<_>>().map(JsSet)
    }

    pub async fn count_members(&self, billing_account_id: &str) -> Result<f64> {
        let sql = "select count(*) as \"count\" from \"billingAccountMembers\" where \"billingAccountId\" = $1";
        let row = self.db.query(sql, &[billing_account_id.into()]).await?.first_or_throw()?;
        Ok(number_in(&row, "count"))
    }

    pub async fn move_member(&self, user_id: &str, billing_account_id: &str) -> Result<()> {
        let joined_at = self.ctx.now();
        self.db
            .in_transaction(|trx| async move {
                trx.query(
                    "insert into \"billingAccountMembers\" (\"userId\", \"billingAccountId\", \"joinedAt\") \
                     values ($1, $2, $3) on conflict (\"userId\") do update \
                     set \"billingAccountId\" = $4, \"joinedAt\" = $5",
                    &params![user_id, billing_account_id, joined_at, billing_account_id, joined_at],
                )
                .await?;
                trx.query(
                    "update \"billingAccountMemberHistory\" set \"leftAt\" = $1 \
                     where \"userId\" = $2 and \"leftAt\" is null",
                    &params![joined_at, user_id],
                )
                .await?;
                trx.query(
                    "insert into \"billingAccountMemberHistory\" (\"userId\", \"ownerId\", \"joinedAt\") \
                     select $1 as \"userId\", \"ownerId\", $2 as \"joinedAt\" from \"billingAccounts\" where \"id\" = $3",
                    &params![user_id, joined_at, billing_account_id],
                )
                .await
                .map(|_| ())
            })
            .await
    }

    pub async fn get_owners_left_since(&self, user_id: &str, since: JsDate) -> Result<Vec<String>> {
        let sql = "select \"ownerId\" from \"billingAccountMemberHistory\" \
             where \"userId\" = $1 and \"ownerId\" != $2 and \"leftAt\" >= $3";
        let rows = self.db.query(sql, &params![user_id, user_id, since]).await?.rows;
        rows.into_iter().map(|mut row| text(&mut row, "ownerId")).collect()
    }

    #[js(null)]
    pub async fn get_last_left_family_at(&self, user_id: &str) -> Result<Option<JsDate>> {
        const LAST_LEFT: &str = "select \"billingAccountMemberHistory\".\"leftAt\" from \"billingAccountMemberHistory\" \
             inner join \"users\" as \"owner\" on \"owner\".\"id\" = \"billingAccountMemberHistory\".\"ownerId\" \
             where \"billingAccountMemberHistory\".\"userId\" = $1 \
             and \"billingAccountMemberHistory\".\"ownerId\" != $2 \
             and \"billingAccountMemberHistory\".\"leftAt\" is not null \
             and \"billingAccountMemberHistory\".\"waitLiftedAt\" is null \
             order by \"billingAccountMemberHistory\".\"leftAt\" desc limit $3";
        let stay = self.db.query(LAST_LEFT, &params![user_id, user_id, 1]).await?.first();
        Ok(stay.map(Departure::from_row).transpose()?.and_then(|stay| stay.left_at))
    }

    pub async fn get_or_create_owned_account(&self, owner_id: &str) -> Result<String> {
        let owner = [SqlParam::from(owner_id)];
        let insert = "insert into \"billingAccounts\" (\"ownerId\") values ($1) on conflict (\"ownerId\") do nothing";
        self.db.query(insert, &owner).await?;
        let sql = "select \"id\" from \"billingAccounts\" where \"ownerId\" = $1";
        text(&mut self.db.query(sql, &owner).await?.first_or_throw()?, "id")
    }

    pub async fn delete_account(&self, id: &str) -> Result<()> {
        self.db.query("delete from \"billingAccounts\" where \"id\" = $1", &[id.into()]).await.map(|_| ())
    }

    pub async fn create_invite(&self, invite: NewBillingAccountInvite) -> Result<BillingAccountInvite> {
        let sql = "insert into \"billingAccountInvites\" (\"billingAccountId\", \"email\", \"tokenHash\", \"expiresAt\") \
             values ($1, $2, $3, $4) returning *";
        let NewBillingAccountInvite { billing_account_id, email, token_hash, expires_at } = invite;
        let created = self.db.query(sql, &params![billing_account_id, email, token_hash, expires_at]).await?;
        BillingAccountInvite::from_row(created.first_or_throw()?)
    }

    pub async fn get_pending_invites(&self, billing_account_id: &str) -> Result<Vec<BillingAccountInvite>> {
        let sql = "select * from \"billingAccountInvites\" where \"billingAccountId\" = $1 \
             and \"acceptedAt\" is null and \"revokedAt\" is null and \"expiresAt\" > $2 order by \"createdAt\" asc";
        self.db.query(sql, &params![billing_account_id, self.ctx.now()]).await?.collect()
    }

    pub async fn get_pending_invite_by_token_hash(
        &self,
        token_hash: &str,
        #[js(optional)] options: Option<LockOptions>,
    ) -> Result<Option<PendingInvite>> {
        let mut sql = Sql::new(
            "select \"billingAccountInvites\".\"id\", \"billingAccountInvites\".\"billingAccountId\", \
             \"billingAccountInvites\".\"email\", \"billingAccountInvites\".\"expiresAt\", \
             \"users\".\"name\" as \"ownerName\" from \"billingAccountInvites\" \
             inner join \"billingAccounts\" on \"billingAccounts\".\"id\" = \"billingAccountInvites\".\"billingAccountId\" \
             inner join \"users\" on \"users\".\"id\" = \"billingAccounts\".\"ownerId\" \
             where \"billingAccountInvites\".\"tokenHash\" = ",
        );
        sql.bind(token_hash).push(
            " and \"billingAccountInvites\".\"acceptedAt\" is null \
             and \"billingAccountInvites\".\"revokedAt\" is null and \"billingAccountInvites\".\"expiresAt\" > ",
        );
        sql.bind(self.ctx.now());
        if is_locking(options) {
            sql.push(" for update of \"billingAccountInvites\"");
        }
        self.db.run(&sql).await?.first().map(PendingInvite::from_row).transpose()
    }

    pub async fn revoke_pending_invites(&self, billing_account_id: &str, filter: InviteFilter) -> Result<bool> {
        let now = self.ctx.now();
        let mut sql = Sql::update("billingAccountInvites", |columns| {
            columns.set("revokedAt", now);
        });
        sql.filter_eq("billingAccountId", billing_account_id);
        if let Some(id) = filter.id {
            sql.filter_eq("id", id);
        }
        if let Some(email) = filter.email {
            sql.filter().push("lower(\"email\") = ").bind(to_lower_case(&email));
        }
        sql.push(" and \"acceptedAt\" is null and \"revokedAt\" is null");
        Ok(self.db.run(&sql).await?.affected() > 0)
    }

    pub async fn mark_invite_accepted(&self, id: &str, user_id: &str) -> Result<()> {
        let sql =
            "update \"billingAccountInvites\" set \"acceptedAt\" = $1, \"acceptedByUserId\" = $2 where \"id\" = $3";
        self.db.query(sql, &params![self.ctx.now(), user_id, id]).await.map(|_| ())
    }

    pub async fn mark_invite_email_sent(&self, id: &str) -> Result<()> {
        let sql = "update \"billingAccountInvites\" set \"emailSentAt\" = $1 where \"id\" = $2";
        self.db.query(sql, &params![self.ctx.now(), id]).await.map(|_| ())
    }

    pub async fn get_latest_waiting_departure(&self, user_id: &str, left_since: JsDate) -> Result<Option<Departure>> {
        let mut sql = Sql::new("select \"leftAt\" ");
        push_pending_waits(&mut sql, user_id, left_since).push(" order by \"leftAt\" desc");
        self.db.run(&sql).await?.first().map(Departure::from_row).transpose()
    }

    pub async fn lift_rejoin_wait(&self, user_id: &str, left_since: JsDate, audit: NewAuditEntry) -> Result<bool> {
        self.db
            .transaction(|trx| async move {
                let mut sql = Sql::new("update \"billingAccountMemberHistory\" set \"waitLiftedAt\" = ");
                sql.bind(self.ctx.now()).push(" where \"id\" in (select \"id\" ");
                push_pending_waits(&mut sql, user_id, left_since).push(") and \"waitLiftedAt\" is null");
                if trx.run(&sql).await?.affected() == 0 {
                    return Ok(false);
                }
                trx.run(&insert_audit_entries(vec![audit])?).await?;
                Ok(true)
            })
            .await
    }
}

fn is_locking(options: Option<LockOptions>) -> bool {
    options.and_then(|options| options.for_update) == Some(true)
}

fn text(row: &mut db::Row, column: &str) -> Result<String> {
    String::from_js(row.take(column).unwrap_or_default())
}

fn push_pending_waits<'a>(sql: &'a mut Sql, user_id: &str, left_since: JsDate) -> &'a mut Sql {
    sql.push(PENDING_WAITS).bind(user_id).push(" and \"ownerId\" != ").bind(user_id);
    sql.push(" and \"ownerId\" in (select \"users\".\"id\" from \"users\") and \"leftAt\" > ").bind(left_since);
    sql.push(" and \"waitLiftedAt\" is null")
}
