use component::{Ctx, Result, Row, component};
use db::{Db, FromRow, params};
use futures::try_join;
use js_compat::JsDate;

use crate::dto::admin::billing::{
    UserBilling, UserBillingProviderEvent, UserBillingResponse, UserBillingStatement, UserBillingStatusChange,
    UserBillingSubscription, UserBillingUsage,
};
use crate::schema::enums::{BillingProviderName, BillingRoute, BillingStatus};
use crate::utils::database::with_numbers;

#[derive(Row)]
struct CustomerRow {
    id: String,
    provider: BillingProviderName,
    provider_customer_id: String,
}

#[derive(Row)]
struct SubscriptionRow {
    id: String,
    status: BillingStatus,
    route: BillingRoute,
    current_period_end: JsDate,
    cancel_at: Option<JsDate>,
    ended_at: Option<JsDate>,
}

#[component]
pub struct BillingRepository {
    db: Db,
}

#[component]
impl BillingRepository {
    pub fn new(_ctx: Ctx, db: Db) -> Self {
        Self { db }
    }

    pub async fn get_by_user(&self, user_id: &str) -> Result<UserBillingResponse> {
        let sql = "select \"id\", \"provider\", \"providerCustomerId\" from \"billingCustomers\" where \"userId\" = $1";
        let Some(customer) = self.db.query(sql, &[user_id.into()]).await?.first() else {
            return Ok(UserBillingResponse { billing: None });
        };
        let customer = CustomerRow::from_row(customer)?;
        let subscription = self.get_subscription(&customer.id).await?;
        let (usage, statements, status_changes, provider_events) = try_join!(
            self.get_usage(subscription.as_ref()),
            self.get_statements(&customer.id),
            self.get_status_changes(&customer.id),
            self.get_provider_events(&customer.id),
        )?;
        let subscription = subscription.map(|subscription| UserBillingSubscription {
            status: subscription.status,
            route: subscription.route,
            current_period_end: subscription.current_period_end,
            cancel_at: subscription.cancel_at,
            ended_at: subscription.ended_at,
        });
        let CustomerRow { provider, provider_customer_id, .. } = customer;
        Ok(UserBillingResponse {
            billing: Some(UserBilling {
                provider,
                provider_customer_id,
                subscription,
                usage,
                statements,
                status_changes,
                provider_events,
            }),
        })
    }

    async fn get_subscription(&self, customer_id: &str) -> Result<Option<SubscriptionRow>> {
        let sql = "select \"id\", \"status\", \"route\", \"currentPeriodEnd\", \"cancelAt\", \"endedAt\" \
             from \"billingSubscriptions\" where \"billingCustomerId\" = $1 \
             order by \"endedAt\" IS NULL desc, \"startedAt\" desc";
        self.db.query(sql, &[customer_id.into()]).await?.first().map(SubscriptionRow::from_row).transpose()
    }

    async fn get_usage(&self, subscription: Option<&SubscriptionRow>) -> Result<Vec<UserBillingUsage>> {
        let Some(subscription) = subscription else {
            return Ok(Vec::new());
        };
        let sql = "select \"day\", \"megabyteMonths\", \"reportedAt\", \"reportAttempts\", \"lastReportError\" \
             from \"billingUsageRecords\" where \"billingSubscriptionId\" = $1 order by \"day\" desc limit $2";
        let rows = self.db.query(sql, &params![&subscription.id, 30]).await?.rows;
        rows.into_iter().map(|row| UserBillingUsage::from_row(with_numbers(row, &["megabyteMonths"]))).collect()
    }

    async fn get_statements(&self, customer_id: &str) -> Result<Vec<UserBillingStatement>> {
        const STATEMENTS: &str = "select \"providerInvoiceId\", \"billingStatements\".\"status\", \"total\", \
             \"billingStatements\".\"currency\", \"periodEnd\" from \"billingStatements\" \
             inner join \"billingSubscriptions\" \
             on \"billingSubscriptions\".\"id\" = \"billingStatements\".\"billingSubscriptionId\" \
             where \"billingSubscriptions\".\"billingCustomerId\" = $1 order by \"periodEnd\" desc limit $2";
        let rows = self.db.query(STATEMENTS, &params![customer_id, 12]).await?.rows;
        rows.into_iter().map(|row| UserBillingStatement::from_row(with_numbers(row, &["total"]))).collect()
    }

    async fn get_status_changes(&self, customer_id: &str) -> Result<Vec<UserBillingStatusChange>> {
        const CHANGES: &str = "select \"billingStatusChanges\".\"id\", \"toStatus\", \"reason\", \"changedAt\" \
             from \"billingStatusChanges\" inner join \"billingSubscriptions\" \
             on \"billingSubscriptions\".\"id\" = \"billingStatusChanges\".\"billingSubscriptionId\" \
             where \"billingSubscriptions\".\"billingCustomerId\" = $1 order by \"changedAt\" desc limit $2";
        self.db.query(CHANGES, &params![customer_id, 20]).await?.collect()
    }

    async fn get_provider_events(&self, customer_id: &str) -> Result<Vec<UserBillingProviderEvent>> {
        const EVENTS: &str = "select \"providerEventId\", \"type\", \"occurredAt\" from \"billingProviderEvents\" \
             inner join \"billingSubscriptions\" \
             on \"billingSubscriptions\".\"id\" = \"billingProviderEvents\".\"billingSubscriptionId\" \
             where \"billingSubscriptions\".\"billingCustomerId\" = $1 order by \"occurredAt\" desc limit $2";
        self.db.query(EVENTS, &params![customer_id, 20]).await?.collect()
    }
}
