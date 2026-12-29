use component::{JsMap, Model, Rest, Result, Row, component};
use db::{Db, FromRow, Rows, Sql, params};
use js_compat::{JsDate, JsValue};

use crate::repositories::billing_entitlement::count_entitled_users;
use crate::repositories::billing_metrics::{NoticeCount, count_customers, count_notices};
use crate::schema::enums::{
    BillingInactiveReason, BillingNoticeKind, BillingProviderName, BillingRoute, BillingStatus,
};
use crate::types::billing::BillingSubscription;
use crate::utils::js;
use crate::utils::rows::RowsExt;

const NEW: &str = BillingStatus::New.as_str();
const ACTIVE: &str = BillingStatus::Active.as_str();
const INACTIVE: &str = BillingStatus::Inactive.as_str();
const PAYMENT_FAILED: &str = BillingInactiveReason::PaymentFailed.as_str();

#[derive(Clone, Debug, Default, Model)]
pub struct WithTotal<T> {
    pub total: f64,
    pub items: Vec<T>,
}

impl<T: FromRow> WithTotal<T> {
    fn from_rows(rows: Rows) -> Result<Self> {
        let total = rows.rows.first().and_then(|row| row.get("matching")).map_or(0.0, js::to_number);
        Ok(Self { total, items: rows.collect()? })
    }
}

#[derive(Clone, Copy, Debug, Default, Model, Row)]
pub struct SubscriptionCounts {
    pub new: f64,
    pub active: f64,
    pub past_due: f64,
    pub inactive: f64,
    pub paused: f64,
    pub cancelling: f64,
    pub ended_recently: f64,
}

#[derive(Clone, Debug, Model, Row)]
pub struct CurrentPeriodUsage {
    pub subscription_id: String,
    pub currency: String,
    pub unit_amount_decimal: String,
    pub megabyte_months: f64,
    pub days: f64,
    pub entitled_days: f64,
    #[model(optional)]
    pub funded: Option<f64>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct StatementTotals {
    pub currency: String,
    pub outstanding: f64,
    pub outstanding_count: f64,
    pub paid: f64,
}

#[derive(Clone, Debug, Model)]
pub struct OutstandingStatement {
    pub provider_invoice_id: String,
    pub status: String,
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub currency: String,
    pub document_url: Option<String>,
    pub payment_failed_at: Option<JsDate>,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub amount: f64,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Row)]
struct StatementRow {
    provider_invoice_id: String,
    status: String,
    period_start: JsDate,
    period_end: JsDate,
    total: JsValue,
    currency: String,
    document_url: Option<String>,
    payment_failed_at: Option<JsDate>,
    user_id: Option<String>,
    email: Option<String>,
}

impl FromRow for OutstandingStatement {
    fn from_row(row: db::Row) -> Result<Self> {
        let row = StatementRow::from_row(row)?;
        Ok(Self {
            provider_invoice_id: row.provider_invoice_id,
            status: row.status,
            period_start: row.period_start,
            period_end: row.period_end,
            currency: row.currency,
            document_url: row.document_url,
            payment_failed_at: row.payment_failed_at,
            user_id: row.user_id,
            email: row.email,
            amount: js::to_number(&row.total),
            rest: Rest::default(),
        })
    }
}

macro_rules! dashboard_subscription_and {
    ($name:ident { $($field:ident: $kind:ty,)* }) => {
        #[derive(Clone, Debug, Model, Row)]
        pub struct $name {
            pub subscription_id: String,
            pub provider: BillingProviderName,
            pub provider_subscription_id: String,
            pub status: BillingStatus,
            pub inactive_reason: Option<BillingInactiveReason>,
            pub route: BillingRoute,
            pub currency: String,
            pub current_period_start: JsDate,
            pub current_period_end: JsDate,
            pub cancel_at: Option<JsDate>,
            pub ended_at: Option<JsDate>,
            pub payment_failed_at: Option<JsDate>,
            pub user_id: Option<String>,
            pub email: Option<String>,
            $(pub $field: $kind,)*
            #[model(rest)]
            pub rest: Rest,
        }
    };
}

dashboard_subscription_and! {
    DashboardSubscription {}
}

dashboard_subscription_and! {
    DashboardSubscriptionWithInactivity {
        inactive_since: Option<JsDate>,
    }
}

dashboard_subscription_and! {
    DashboardSubscriptionWithUsage {
        days: f64,
        oldest_day: JsDate,
        report_attempts: f64,
        last_report_error: Option<String>,
    }
}

#[derive(Clone, Copy, Debug, Default, Model, Row)]
pub struct UnreportedUsageSummary {
    pub records: f64,
    pub stale: f64,
    pub failing: f64,
    pub oldest_day: Option<JsDate>,
}

#[derive(Clone, Copy, Debug, Model)]
pub struct LatestNotice {
    pub kind: BillingNoticeKind,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RecentNotice {
    pub id: String,
    pub kind: BillingNoticeKind,
    pub created_at: JsDate,
    pub user_id: String,
    pub email: String,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Row)]
struct FamilyPayer {
    user_id: String,
    owner_id: String,
}

#[derive(Row)]
struct UserNotice {
    user_id: String,
    kind: BillingNoticeKind,
    created_at: JsDate,
}

macro_rules! select_subscriptions {
    ($columns:expr, $clauses:expr) => {
        concat!(
            "select \"billingSubscriptions\".\"id\" as \"subscriptionId\", \"billingSubscriptions\".\"provider\", ",
            "\"billingSubscriptions\".\"providerSubscriptionId\", \"billingSubscriptions\".\"status\", ",
            "\"billingSubscriptions\".\"inactiveReason\", \"billingSubscriptions\".\"route\", ",
            "\"billingSubscriptions\".\"currency\", \"billingSubscriptions\".\"currentPeriodStart\", ",
            "\"billingSubscriptions\".\"currentPeriodEnd\", \"billingSubscriptions\".\"cancelAt\", ",
            "\"billingSubscriptions\".\"endedAt\", \"billingSubscriptions\".\"paymentFailedAt\", ",
            "\"billingCustomers\".\"userId\", \"users\".\"email\"",
            $columns,
            " from \"billingSubscriptions\" inner join \"billingCustomers\" ",
            "on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" ",
            "left join \"users\" on \"users\".\"id\" = \"billingCustomers\".\"userId\" ",
            $clauses
        )
    };
}

macro_rules! inactive_since {
    () => {
        ", (select max(\"billingStatusChanges\".\"changedAt\") as \"changedAt\" from \"billingStatusChanges\" \
         where \"billingStatusChanges\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\" \
         and \"billingStatusChanges\".\"toStatus\" = $1) as \"inactiveSince\""
    };
}

macro_rules! matching {
    () => {
        ", count(*) over () as \"matching\""
    };
}

#[component]
pub struct BillingDashboardRepository {
    db: Db,
}

#[component]
impl BillingDashboardRepository {
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    pub async fn get_subscription_counts(&self, ended_since: JsDate) -> Result<SubscriptionCounts> {
        const COUNTS: &str = "select \
             count(*) filter(where \"endedAt\" is null and \"status\" = $1) as \"new\", \
             count(*) filter(where \"endedAt\" is null and \"status\" = $2) as \"active\", \
             count(*) filter(where \"endedAt\" is null and \"status\" = $3 and \"paymentFailedAt\" is not null) \
             as \"pastDue\", \
             count(*) filter(where \"endedAt\" is null and \"status\" = $4) as \"inactive\", \
             count(*) filter(where \"endedAt\" is null and \"status\" = $5 and \"inactiveReason\" = $6) as \"paused\", \
             count(*) filter(where \"endedAt\" is null and \"cancelAt\" is not null) as \"cancelling\", \
             count(*) filter(where \"endedAt\" >= $7) as \"endedRecently\" from \"billingSubscriptions\"";
        let params = params![NEW, ACTIVE, ACTIVE, INACTIVE, INACTIVE, PAYMENT_FAILED, ended_since];
        let counts = self.db.query(COUNTS, &params).await?;
        let names = ["new", "active", "pastDue", "inactive", "paused", "cancelling", "endedRecently"];
        counts.numbers(&names).take_first_or_throw()
    }

    pub async fn count_customers(&self) -> Result<f64> {
        count_customers(&self.db).await
    }

    pub async fn count_entitled_users(&self, now: JsDate) -> Result<f64> {
        count_entitled_users(&self.db, now).await
    }

    pub async fn get_current_period_usage(&self) -> Result<Vec<CurrentPeriodUsage>> {
        const USAGE: &str = "select \"billingSubscriptions\".\"id\" as \"subscriptionId\", \
             \"billingSubscriptions\".\"currency\", \
             (array_agg(\"billingUsageRecords\".\"creditFunded\" \
             ORDER BY \"billingUsageRecords\".day DESC))[1] as \"funded\", \
             sum(\"billingUsageRecords\".\"megabyteMonths\") as \"megabyteMonths\", count(*) as \"days\", \
             count(*) filter(where \"billingUsageRecords\".\"entitled\" = $1) as \"entitledDays\", \
             (array_agg(\"billingUsageRecords\".\"unitAmountDecimal\" \
             ORDER BY \"billingUsageRecords\".\"day\" DESC))[1] as \"unitAmountDecimal\" \
             from \"billingSubscriptions\" inner join \"billingUsageRecords\" \
             on \"billingUsageRecords\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\" \
             where \"billingSubscriptions\".\"endedAt\" is null and \"billingSubscriptions\".\"status\" != $2 \
             and \"billingUsageRecords\".\"day\" + interval '12 hours' >= \
             \"billingSubscriptions\".\"currentPeriodStart\" \
             and \"billingUsageRecords\".\"day\" + interval '12 hours' < \"billingSubscriptions\".\"currentPeriodEnd\" \
             group by \"billingSubscriptions\".\"id\", \"billingSubscriptions\".\"currency\"";
        let rows = self.db.query(USAGE, &params![true, NEW]).await?;
        rows.numbers(&["megabyteMonths", "days", "entitledDays", "funded"]).collect()
    }

    pub async fn get_statement_totals(&self, since: JsDate) -> Result<Vec<StatementTotals>> {
        const TOTALS: &str = "select \"currency\", \
             sum(\"total\") filter(where \"status\" in ($1, $2)) as \"outstanding\", \
             count(*) filter(where \"status\" in ($3, $4)) as \"outstandingCount\", \
             sum(\"total\") filter(where \"status\" = $5 and \"paidAt\" >= $6) as \"paid\" \
             from \"billingStatements\" group by \"currency\"";
        let params = params!["open", "uncollectible", "open", "uncollectible", "paid", since];
        let rows = self.db.query(TOTALS, &params).await?;
        rows.numbers(&["outstanding", "outstandingCount", "paid"]).collect()
    }

    pub async fn get_outstanding_statements(&self, limit: f64) -> Result<WithTotal<OutstandingStatement>> {
        const OUTSTANDING: &str = concat!(
            "select \"billingStatements\".\"providerInvoiceId\", \"billingStatements\".\"status\", ",
            "\"billingStatements\".\"periodStart\", \"billingStatements\".\"periodEnd\", ",
            "\"billingStatements\".\"total\", \"billingStatements\".\"currency\", ",
            "\"billingStatements\".\"documentUrl\", \"billingSubscriptions\".\"paymentFailedAt\", ",
            "\"billingCustomers\".\"userId\", \"users\".\"email\"",
            matching!(),
            " from \"billingStatements\" inner join \"billingSubscriptions\" ",
            "on \"billingSubscriptions\".\"id\" = \"billingStatements\".\"billingSubscriptionId\" ",
            "inner join \"billingCustomers\" ",
            "on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" ",
            "left join \"users\" on \"users\".\"id\" = \"billingCustomers\".\"userId\" ",
            "where \"billingStatements\".\"status\" in ($1, $2) ",
            "order by \"billingStatements\".\"periodEnd\" limit $3"
        );
        WithTotal::from_rows(self.db.query(OUTSTANDING, &params!["open", "uncollectible", limit]).await?)
    }

    pub async fn get_payment_failures(&self, limit: f64) -> Result<WithTotal<DashboardSubscriptionWithInactivity>> {
        const FAILURES: &str = select_subscriptions!(
            concat!(inactive_since!(), matching!()),
            "where \"billingSubscriptions\".\"endedAt\" is null \
             and (\"billingSubscriptions\".\"paymentFailedAt\" is not null \
             or (\"billingSubscriptions\".\"status\" = $2 and \"billingSubscriptions\".\"inactiveReason\" = $3)) \
             order by \"billingSubscriptions\".\"paymentFailedAt\" asc limit $4"
        );
        WithTotal::from_rows(self.db.query(FAILURES, &params![INACTIVE, INACTIVE, PAYMENT_FAILED, limit]).await?)
    }

    pub async fn get_unreported_usage_summary(&self, stale_before: JsDate) -> Result<UnreportedUsageSummary> {
        let sql = "select count(*) as \"records\", count(*) filter(where \"day\" < $1) as \"stale\", \
             count(*) filter(where \"reportAttempts\" > $2) as \"failing\", min(\"day\") as \"oldestDay\" \
             from \"billingUsageRecords\" where \"reportedAt\" is null";
        let summary = self.db.query(sql, &params![stale_before, 0]).await?;
        summary.numbers(&["records", "stale", "failing"]).take_first_or_throw()
    }

    pub async fn get_unreported_usage(
        &self,
        stale_before: JsDate,
        limit: f64,
    ) -> Result<WithTotal<DashboardSubscriptionWithUsage>> {
        const UNREPORTED: &str = select_subscriptions!(
            concat!(
                ", count(*) as \"days\", min(\"billingUsageRecords\".\"day\") as \"oldestDay\", ",
                "max(\"billingUsageRecords\".\"reportAttempts\") as \"reportAttempts\", ",
                "(array_agg(\"billingUsageRecords\".\"lastReportError\" ORDER BY \"billingUsageRecords\".\"day\" DESC) ",
                "FILTER (WHERE \"billingUsageRecords\".\"lastReportError\" IS NOT NULL))[1] as \"lastReportError\"",
                matching!()
            ),
            "inner join \"billingUsageRecords\" \
             on \"billingUsageRecords\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\" \
             where \"billingUsageRecords\".\"reportedAt\" is null \
             group by \"billingSubscriptions\".\"id\", \"billingCustomers\".\"id\", \"users\".\"id\" \
             having (min(\"billingUsageRecords\".\"day\") < $1 or max(\"billingUsageRecords\".\"reportAttempts\") > $2) \
             order by \"oldestDay\" limit $3"
        );
        let rows = self.db.query(UNREPORTED, &params![stale_before, 0, limit]).await?;
        WithTotal::from_rows(rows.numbers(&["days", "reportAttempts"]))
    }

    pub async fn get_carry_candidates(&self, limit: f64, offset: f64) -> Result<Vec<DashboardSubscription>> {
        const CANDIDATES: &str = select_subscriptions!(
            "",
            "where \"billingSubscriptions\".\"endedAt\" is null and \"billingSubscriptions\".\"status\" != $1 \
             and (select \"billingStatements\".\"total\" from \"billingStatements\" \
             where \"billingStatements\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\" \
             and \"billingStatements\".\"periodEnd\" <= \"billingSubscriptions\".\"currentPeriodStart\" \
             order by \"billingStatements\".\"periodStart\" desc limit $2) = $3 \
             order by \"billingSubscriptions\".\"currentPeriodEnd\", \"billingSubscriptions\".\"id\" \
             limit $4 offset $5"
        );
        self.db.query(CANDIDATES, &params![NEW, 1, 0, limit, offset]).await?.collect()
    }

    pub async fn get_renewals(
        &self,
        from: JsDate,
        until: JsDate,
        limit: f64,
    ) -> Result<WithTotal<DashboardSubscription>> {
        const RENEWALS: &str = select_subscriptions!(
            matching!(),
            "where \"billingSubscriptions\".\"endedAt\" is null and \"billingSubscriptions\".\"status\" = $1 \
             and \"billingSubscriptions\".\"cancelAt\" is null \
             and \"billingSubscriptions\".\"currentPeriodEnd\" >= $2 \
             and \"billingSubscriptions\".\"currentPeriodEnd\" <= $3 \
             order by \"billingSubscriptions\".\"currentPeriodEnd\" limit $4"
        );
        WithTotal::from_rows(self.db.query(RENEWALS, &params![ACTIVE, from, until, limit]).await?)
    }

    pub async fn get_cancellations(&self, ended_since: JsDate, limit: f64) -> Result<WithTotal<DashboardSubscription>> {
        const CANCELLATIONS: &str = select_subscriptions!(
            matching!(),
            "where ((\"billingSubscriptions\".\"endedAt\" is null and \"billingSubscriptions\".\"cancelAt\" is not null) \
             or \"billingSubscriptions\".\"endedAt\" >= $1) \
             order by coalesce(\"billingSubscriptions\".\"endedAt\", \"billingSubscriptions\".\"cancelAt\") desc limit $2"
        );
        WithTotal::from_rows(self.db.query(CANCELLATIONS, &params![ended_since, limit]).await?)
    }

    pub async fn get_stopped_subscriptions(
        &self,
        ended_since: JsDate,
    ) -> Result<Vec<DashboardSubscriptionWithInactivity>> {
        const STOPPED: &str = select_subscriptions!(
            inactive_since!(),
            "where not exists (select \"newer\".\"id\" from \"billingSubscriptions\" as \"newer\" \
             where \"newer\".\"billingCustomerId\" = \"billingSubscriptions\".\"billingCustomerId\" \
             and \"newer\".\"startedAt\" > \"billingSubscriptions\".\"startedAt\") and \"users\".\"id\" is not null \
             and ((\"billingSubscriptions\".\"endedAt\" >= $2 and exists (select \"billingStatusChanges\".\"id\" \
             from \"billingStatusChanges\" \
             where \"billingStatusChanges\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\" \
             and \"billingStatusChanges\".\"toStatus\" = $3)) or (\"billingSubscriptions\".\"endedAt\" is null \
             and \"billingSubscriptions\".\"status\" = $4 and \"billingSubscriptions\".\"inactiveReason\" = $5))"
        );
        let params = params![INACTIVE, ended_since, ACTIVE, INACTIVE, PAYMENT_FAILED];
        self.db.query(STOPPED, &params).await?.collect()
    }

    pub async fn get_family_payers(&self, user_ids: &[String]) -> Result<JsMap<String, String>> {
        if user_ids.is_empty() {
            return Ok(JsMap::default());
        }
        let mut sql = Sql::new(
            "select \"billingAccountMembers\".\"userId\", \"billingAccounts\".\"ownerId\" \
             from \"billingAccountMembers\" inner join \"billingAccounts\" \
             on \"billingAccounts\".\"id\" = \"billingAccountMembers\".\"billingAccountId\"",
        );
        sql.filter_in("billingAccountMembers.userId", user_ids);
        sql.filter().push("\"billingAccounts\".\"ownerId\" != \"billingAccountMembers\".\"userId\"");
        let payers: Vec<FamilyPayer> = self.db.run(&sql).await?.collect()?;
        Ok(JsMap(payers.into_iter().map(|payer| (payer.user_id, payer.owner_id)).collect()))
    }

    pub async fn get_credit_holder_ids(&self, user_ids: &[String]) -> Result<Vec<String>> {
        if user_ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut sql = Sql::new("select distinct \"userId\" from \"storageCredits\"");
        sql.filter_in("userId", user_ids);
        self.db.run(&sql).await?.values("userId")
    }

    pub async fn get_latest_subscriptions(&self, user_ids: &[String]) -> Result<JsMap<String, BillingSubscription>> {
        let mut latest = JsMap::default();
        if user_ids.is_empty() {
            return Ok(latest);
        }
        let mut sql = Sql::new(
            "select distinct on (\"billingCustomers\".\"userId\") \"billingSubscriptions\".*, \
             \"billingCustomers\".\"userId\" from \"billingSubscriptions\" inner join \"billingCustomers\" \
             on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\"",
        );
        sql.filter_in("billingCustomers.userId", user_ids).push(
            " order by \"billingCustomers\".\"userId\", \"billingSubscriptions\".\"endedAt\" IS NULL desc, \
             \"billingSubscriptions\".\"startedAt\" desc",
        );
        for mut row in self.db.run(&sql).await?.rows {
            if let Some(JsValue::String(user_id)) = row.take("userId") {
                latest.insert(user_id, BillingSubscription::from_row(row)?);
            }
        }
        Ok(latest)
    }

    pub async fn get_latest_notices(&self, user_ids: &[String]) -> Result<JsMap<String, LatestNotice>> {
        if user_ids.is_empty() {
            return Ok(JsMap::default());
        }
        let mut sql =
            Sql::new("select distinct on (\"userId\") \"userId\", \"kind\", \"createdAt\" from \"billingNotices\"");
        sql.filter_in("userId", user_ids).push(" order by \"userId\", \"createdAt\" desc");
        let notices: Vec<UserNotice> = self.db.run(&sql).await?.collect()?;
        let latest = |notice: UserNotice| {
            let UserNotice { user_id, kind, created_at } = notice;
            (user_id, LatestNotice { kind, created_at })
        };
        Ok(JsMap(notices.into_iter().map(latest).collect()))
    }

    pub async fn get_notice_counts(&self, since: JsDate) -> Result<Vec<NoticeCount>> {
        count_notices(&self.db, since).await
    }

    pub async fn get_recent_notices(&self, limit: f64) -> Result<WithTotal<RecentNotice>> {
        const RECENT: &str = concat!(
            "select \"billingNotices\".\"id\", \"billingNotices\".\"kind\", \"billingNotices\".\"createdAt\", ",
            "\"billingNotices\".\"userId\", \"users\".\"email\"",
            matching!(),
            " from \"billingNotices\" inner join \"users\" on \"users\".\"id\" = \"billingNotices\".\"userId\" ",
            "order by \"billingNotices\".\"createdAt\" desc limit $1"
        );
        WithTotal::from_rows(self.db.query(RECENT, &[limit.into()]).await?)
    }
}
