use component::{Ctx, Model, Rest, Result, Row, component};
use db::{Db, FromRow, params};
use js_compat::JsDate;

use crate::schema::enums::{BillingInactiveReason, BillingNoticeKind, BillingStatus};
use crate::utils::rows::RowsExt;

#[derive(Clone, Debug, Model, Row)]
pub struct SubscriptionsInState {
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub past_due: bool,
    pub cancelling: bool,
    pub count: f64,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct EndedSubscriptions {
    pub inactive_reason: Option<BillingInactiveReason>,
    pub count: f64,
}

#[derive(Clone, Copy, Debug, Default, Model, Row)]
pub struct UpcomingCounts {
    pub renewals: f64,
    pub cancellations: f64,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash)]
pub enum FreeStorageSource {
    Offer,
    Direct,
    Domain,
}

#[derive(Clone, Debug, Model, Row)]
pub struct FreeStorage {
    pub source: FreeStorageSource,
    pub id: String,
    pub name: String,
    pub claims: f64,
    pub payers: f64,
    pub granted: f64,
    pub covered: f64,
    pub stored: f64,
}

#[derive(Clone, Debug, Model, Row)]
pub struct OutstandingStatements {
    pub currency: String,
    pub status: String,
    pub count: f64,
    pub total: f64,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RecentStatements {
    pub currency: String,
    pub status: String,
    pub total: f64,
}

#[derive(Clone, Copy, Debug, Default, Model, Row)]
pub struct UsageReportingHealth {
    pub unreported: f64,
    pub failing: f64,
    pub oldest_created_at: Option<JsDate>,
}

#[derive(Clone, Copy, Debug, Model, Row)]
pub struct NoticeCount {
    pub kind: BillingNoticeKind,
    pub count: f64,
}

#[derive(Clone, Debug, Model, Row)]
pub struct OpenSubscription {
    pub id: String,
    pub currency: String,
    pub current_period_start: JsDate,
    pub current_period_end: JsDate,
    #[model(rest)]
    pub rest: Rest,
}

pub(crate) async fn count_customers(db: &Db) -> Result<f64> {
    db.query("select count(*) as \"count\" from \"billingCustomers\"", &[]).await?.count()
}

pub(crate) async fn count_entitled_users(db: &Db, now: JsDate) -> Result<f64> {
    const ENTITLED: &str = "select count(distinct \"users\".\"id\") as \"count\" from \"users\" \
         left join \"billingAccountMembers\" on \"billingAccountMembers\".\"userId\" = \"users\".\"id\" \
         left join \"billingAccounts\" on \"billingAccounts\".\"id\" = \"billingAccountMembers\".\"billingAccountId\" \
         inner join \"users\" as \"payers\" \
         on \"payers\".\"id\" = coalesce(\"billingAccounts\".\"ownerId\", \"users\".\"id\") \
         inner join \"billingEntitlements\" on (\"billingEntitlements\".\"userId\" = \"payers\".\"id\" \
         or \"billingEntitlements\".\"domain\" = lower(split_part(\"payers\".\"email\", '@', 2))) \
         where \"billingEntitlements\".\"createdAt\" <= $1 and \"billingEntitlements\".\"revokedAt\" is null \
         and (\"billingEntitlements\".\"requiresSubscription\" = $2 or \"payers\".\"id\" in \
         (select \"billingCustomers\".\"userId\" from \"billingSubscriptions\" inner join \"billingCustomers\" \
         on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" \
         where \"billingSubscriptions\".\"status\" = $3 and \"billingSubscriptions\".\"endedAt\" is null)) \
         and (\"billingEntitlements\".\"endsAt\" is null or \"billingEntitlements\".\"endsAt\" > $4)";
    db.query(ENTITLED, &params![now, false, BillingStatus::Active.as_str(), now]).await?.count()
}

pub(crate) async fn count_notices(db: &Db, since: JsDate) -> Result<Vec<NoticeCount>> {
    let sql = "select \"kind\", count(*) as \"count\" from \"billingNotices\" where \"createdAt\" >= $1 \
         group by \"kind\"";
    db.query(sql, &[since.into()]).await?.numbers(&["count"]).collect()
}

#[component]
pub struct BillingMetricsRepository {
    db: Db,
}

#[component]
impl BillingMetricsRepository {
    pub fn new(_ctx: Ctx, db: Db) -> Self {
        Self { db }
    }

    pub async fn count_open_subscriptions_by_state(&self) -> Result<Vec<SubscriptionsInState>> {
        let sql = "select \"status\", \"inactiveReason\", \"paymentFailedAt\" is not null as \"pastDue\", \
             \"cancelAt\" is not null as \"cancelling\", count(*) as \"count\" from \"billingSubscriptions\" \
             where \"endedAt\" is null group by \"status\", \"inactiveReason\", \"pastDue\", \"cancelling\"";
        self.db.query(sql, &[]).await?.numbers(&["count"]).collect()
    }

    pub async fn count_ended_subscriptions(&self, since: JsDate) -> Result<Vec<EndedSubscriptions>> {
        let sql = "select \"inactiveReason\", count(*) as \"count\" from \"billingSubscriptions\" \
             where \"endedAt\" >= $1 group by \"inactiveReason\"";
        self.db.query(sql, &[since.into()]).await?.numbers(&["count"]).collect()
    }

    pub async fn count_upcoming(&self, now: JsDate, until: JsDate) -> Result<UpcomingCounts> {
        let sql = "select count(*) filter(where (\"status\" = $1 and \"cancelAt\" is null \
             and \"currentPeriodEnd\" > $2 and \"currentPeriodEnd\" <= $3)) as \"renewals\", \
             count(*) filter(where (\"cancelAt\" > $4 and \"cancelAt\" <= $5)) as \"cancellations\" \
             from \"billingSubscriptions\" where \"endedAt\" is null";
        let params = params![BillingStatus::Active.as_str(), now, until, now, until];
        let counts = self.db.query(sql, &params).await?.numbers(&["renewals", "cancellations"]);
        UpcomingCounts::from_row(counts.first_or_throw()?)
    }

    pub async fn count_customers(&self) -> Result<f64> {
        count_customers(&self.db).await
    }

    pub async fn count_entitled_users(&self, now: JsDate) -> Result<f64> {
        count_entitled_users(&self.db, now).await
    }

    pub async fn free_storage(&self, now: JsDate, included_bytes: f64) -> Result<Vec<FreeStorage>> {
        let params = params![now, now, BillingStatus::Active.as_str(), included_bytes];
        let rows = self.db.query(FREE_STORAGE, &params).await?;
        rows.numbers(&["claims", "payers", "granted", "covered", "stored"]).collect()
    }

    pub async fn sum_outstanding_statements(&self) -> Result<Vec<OutstandingStatements>> {
        let sql = "select \"currency\", \"status\", count(*) as \"count\", sum(\"total\") as \"total\" \
             from \"billingStatements\" where \"status\" in ($1, $2) group by \"currency\", \"status\"";
        self.db.query(sql, &params!["open", "uncollectible"]).await?.numbers(&["count", "total"]).collect()
    }

    pub async fn sum_recent_statements(&self, from: JsDate, until: JsDate) -> Result<Vec<RecentStatements>> {
        let sql = "select \"currency\", \"status\", sum(\"total\") as \"total\" from \"billingStatements\" \
             where ((\"status\" = $1 and \"paidAt\" >= $2 and \"paidAt\" <= $3) \
             or (\"status\" != $4 and \"periodEnd\" >= $5 and \"periodEnd\" <= $6)) \
             group by \"currency\", \"status\"";
        let params = params!["paid", from, until, "paid", from, until];
        self.db.query(sql, &params).await?.numbers(&["total"]).collect()
    }

    pub async fn get_usage_reporting_health(&self) -> Result<UsageReportingHealth> {
        let sql = "select count(*) as \"unreported\", \
             count(*) filter(where \"lastReportError\" is not null) as \"failing\", \
             min(\"createdAt\") as \"oldestCreatedAt\" from \"billingUsageRecords\" where \"reportedAt\" is null";
        let health = self.db.query(sql, &[]).await?.numbers(&["unreported", "failing"]);
        UsageReportingHealth::from_row(health.first_or_throw()?)
    }

    pub async fn count_notices_by_kind(&self, since: JsDate) -> Result<Vec<NoticeCount>> {
        count_notices(&self.db, since).await
    }

    pub async fn get_open_subscriptions(&self) -> Result<Vec<OpenSubscription>> {
        let sql = "select \"id\", \"currency\", \"currentPeriodStart\", \"currentPeriodEnd\" \
             from \"billingSubscriptions\" where \"endedAt\" is null";
        self.db.query(sql, &[]).await?.collect()
    }
}

const FREE_STORAGE: &str = r#"
      with usage as (
        select coalesce(a."ownerId", u.id) as payer,
               coalesce(sum(m."billableBytes"), 0) as billable, coalesce(sum(m."sizeBytes"), 0) as stored
        from users u
        left join "billingAccountMembers" f on f."userId" = u.id
        left join "billingAccounts" a on a.id = f."billingAccountId"
        left join connections c on c."userId" = u.id
        left join "connectionMetrics" m on m."connectionId" = c.id
        group by 1
      ), eligible as (
        select usage.*, e.id, e."keepMinimum", e."endsAt", e."createdAt",
               e."freeGigabytes"::bigint * 1000000000 as quota,
               coalesce(cl."offerId"::text, case when e.domain is null then 'direct' else 'domain' end) as bucket
        from usage
        join users u on u.id = usage.payer
        join "billingEntitlements" e on e."userId" = u.id or e.domain = lower(split_part(u.email, '@', 2))
        left join "storageOfferClaims" cl on cl."entitlementId" = e.id
        where e."createdAt" <= $1 and e."revokedAt" is null and (e."endsAt" is null or e."endsAt" > $2)
          and (not e."requiresSubscription" or exists (
            select 1 from "billingCustomers" c join "billingSubscriptions" s on s."billingCustomerId" = c.id
            where c."userId" = u.id and s.status = $3 and s."endedAt" is null
          ))
      ), effective as (
        select distinct on (payer) *
        from eligible
        order by payer, (not "keepMinimum" and (quota is null or quota >= billable)) desc,
                 quota desc nulls first, "keepMinimum", "endsAt" desc nulls first, "createdAt", id
      ), sources as (
        select 'offer' as source, o.id::text, o.name, count(cl.id) as claims
        from "storageOffers" o left join "storageOfferClaims" cl on cl."offerId" = o.id
        group by o.id
        union all values ('direct', 'direct', 'Direct grants', 0), ('domain', 'domain', 'Email domains', 0)
      )
      select s.*, count(e.payer) as payers, coalesce(sum(e.stored), 0) as stored,
             coalesce(sum(e.quota), 0) as granted,
             coalesce(sum(least(e.quota, greatest(0, e.billable - case when e."keepMinimum" then $4::bigint else 0 end))), 0) as covered
      from sources s left join effective e on e.bucket = s.id
      group by s.source, s.id, s.name, s.claims
    "#;
