use component::{Ctx, Model, Rest, Result, Row, component};
use db::{Db, Sql, params};
use js_compat::JsDate;

use crate::schema::enums::{BillingInactiveReason, BillingNoticeKind, BillingStatus};

#[derive(Clone, Debug, Model, Row)]
pub struct SentNotice {
    pub user_id: String,
    pub kind: BillingNoticeKind,
    pub reference: String,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct SubscriptionToNotify {
    pub id: String,
    pub provider_subscription_id: String,
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub cancel_at: Option<JsDate>,
    pub ended_at: Option<JsDate>,
    pub payment_failed_at: Option<JsDate>,
    pub user_id: String,
    pub email: String,
    pub was_active: bool,
    pub inactive_since: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}

#[component]
pub struct BillingNoticeRepository {
    db: Db,
}

#[component]
impl BillingNoticeRepository {
    pub fn new(_ctx: Ctx, db: Db) -> Self {
        Self { db }
    }

    pub async fn get_notices(&self, kinds: &[BillingNoticeKind]) -> Result<Vec<SentNotice>> {
        let mut sql = Sql::new("select \"userId\", \"kind\", \"reference\", \"createdAt\" from \"billingNotices\"");
        sql.filter_in("kind", kinds.iter().map(BillingNoticeKind::as_str));
        self.db.run(&sql).await?.collect()
    }

    pub async fn record(
        &self,
        user_id: &str,
        kind: BillingNoticeKind,
        reference: &str,
        created_at: JsDate,
    ) -> Result<()> {
        let sql = "insert into \"billingNotices\" (\"userId\", \"kind\", \"reference\", \"createdAt\") \
             values ($1, $2, $3, $4) on conflict (\"userId\", \"kind\", \"reference\") do nothing";
        self.db.query(sql, &params![user_id, kind.as_str(), reference, created_at]).await.map(|_| ())
    }

    pub async fn get_subscriptions_to_notify(&self, ended_since: JsDate) -> Result<Vec<SubscriptionToNotify>> {
        const TO_NOTIFY: &str = "select \"billingSubscriptions\".\"id\", \
             \"billingSubscriptions\".\"providerSubscriptionId\", \"billingSubscriptions\".\"status\", \
             \"billingSubscriptions\".\"inactiveReason\", \"billingSubscriptions\".\"cancelAt\", \
             \"billingSubscriptions\".\"endedAt\", \"billingSubscriptions\".\"paymentFailedAt\", \
             \"users\".\"id\" as \"userId\", \"users\".\"email\", \
             exists (select \"billingStatusChanges\".\"id\" from \"billingStatusChanges\" \
             where \"billingStatusChanges\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\" \
             and \"billingStatusChanges\".\"toStatus\" = $1) as \"wasActive\", \
             (select max(\"billingStatusChanges\".\"changedAt\") as \"changedAt\" from \"billingStatusChanges\" \
             where \"billingStatusChanges\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\" \
             and \"billingStatusChanges\".\"toStatus\" = $2) as \"inactiveSince\" from \"billingSubscriptions\" \
             inner join \"billingCustomers\" \
             on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" \
             inner join \"users\" on \"users\".\"id\" = \"billingCustomers\".\"userId\" \
             where \"users\".\"disabled\" = $3 \
             and (\"billingSubscriptions\".\"endedAt\" is null or \"billingSubscriptions\".\"endedAt\" >= $4) \
             and not exists (select \"newer\".\"id\" from \"billingSubscriptions\" as \"newer\" \
             where \"newer\".\"billingCustomerId\" = \"billingSubscriptions\".\"billingCustomerId\" \
             and \"newer\".\"startedAt\" > \"billingSubscriptions\".\"startedAt\")";
        let params = params![BillingStatus::Active.as_str(), BillingStatus::Inactive.as_str(), false, ended_since];
        self.db.query(TO_NOTIFY, &params).await?.collect()
    }
}
