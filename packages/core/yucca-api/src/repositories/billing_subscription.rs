use component::{Callback, Ctx, FromJs, Model, Rest, Result, Row, ToJs, component};
use db::{Columns, Db, FromRow, Sql, SqlParam, params};
use js_compat::{JsDate, JsValue};

use crate::schema::enums::{AuditAction, BillingInactiveReason, BillingProviderName, BillingStatus};
use crate::schema::tables::billing_provider_event::BillingProviderEvent;
use crate::schema::tables::billing_subscription::BillingSubscription;
use crate::types::billing::{BillingSubscriptionState, BillingSubscriptionWithCustomer, StatementPeriod};
use crate::utils::database::{number_in, with_numbers};

#[derive(Clone, Debug, Model)]
pub struct NewBillingProviderEvent {
    pub provider: BillingProviderName,
    pub provider_event_id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub occurred_at: JsDate,
    pub billing_subscription_id: Option<String>,
}

#[derive(Clone, Debug, Model)]
pub struct NewBillingStatusChange {
    pub billing_subscription_id: String,
    pub from_status: Option<BillingStatus>,
    pub to_status: BillingStatus,
    pub reason: String,
}

#[derive(Clone, Debug, Model)]
pub struct NewBillingStatement {
    pub billing_subscription_id: String,
    pub provider: BillingProviderName,
    pub provider_invoice_id: String,
    pub status: String,
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub megabyte_months: f64,
    pub subtotal: f64,
    pub tax: f64,
    pub total: f64,
    pub currency: String,
    pub document_url: Option<String>,
    pub paid_at: Option<JsDate>,
    pub synced_at: JsDate,
}

#[derive(Clone, Debug, Model)]
pub struct OpenSubscriptions {
    pub status: BillingStatus,
    pub count: f64,
}

#[derive(Clone, Debug, Model)]
pub struct SubscriberUsage {
    pub user_id: String,
    pub provider_price_id: String,
    pub billable_bytes: f64,
    pub stored_bytes: f64,
}

#[derive(Clone, Debug, Model, Row)]
pub struct CustomerStatement {
    pub id: String,
    pub billing_subscription_id: String,
    pub provider: BillingProviderName,
    pub provider_invoice_id: String,
    pub status: String,
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub megabyte_months: f64,
    pub subtotal: f64,
    pub tax: f64,
    pub total: f64,
    pub currency: String,
    pub document_url: Option<String>,
    pub synced_at: JsDate,
    pub created_at: JsDate,
    pub paid_at: Option<JsDate>,
    pub paid_at_checked_at: Option<JsDate>,
    pub current_period_start: JsDate,
    pub cancel_at: Option<JsDate>,
    pub ended_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct PaidStatement {
    pub provider_invoice_id: String,
}

#[derive(Clone, Debug, Model, Row)]
pub struct StatementStatus {
    pub status: String,
    pub provider: BillingProviderName,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Row)]
pub struct PeriodBounds {
    pub period_start: JsDate,
    pub period_end: JsDate,
}

#[component]
pub struct BillingSubscriptionRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl BillingSubscriptionRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn with_transaction(
        &self,
        operation: Callback<(BillingSubscriptionRepository,), JsValue>,
    ) -> Result<JsValue> {
        let bound = |trx| operation.call((BillingSubscriptionRepository::new(self.ctx.clone(), trx),));
        self.db.in_transaction(bound).await
    }

    #[js(skip)]
    pub async fn transact<T, F>(&self, operation: impl Fn(Self) -> F + Send + Sync + 'static) -> Result<T>
    where
        T: ToJs + FromJs,
        F: Future<Output = Result<T>> + Send + 'static,
    {
        let operation = Callback::new(move |(subscriptions,): (Self,)| {
            let work = operation(subscriptions);
            async move { work.await.map(ToJs::into_js) }
        });
        T::from_js(self.with_transaction(operation).await?)
    }

    pub async fn create_provider_event(&self, event: NewBillingProviderEvent) -> Result<()> {
        let sql = "insert into \"billingProviderEvents\" \
             (\"provider\", \"providerEventId\", \"type\", \"occurredAt\", \"billingSubscriptionId\") \
             values ($1, $2, $3, $4, $5) on conflict (\"provider\", \"providerEventId\") do nothing";
        let NewBillingProviderEvent { provider, provider_event_id, kind, occurred_at, billing_subscription_id } = event;
        let params = params![provider.as_str(), provider_event_id, kind, occurred_at, billing_subscription_id];
        self.db.query(sql, &params).await.map(|_| ())
    }

    pub async fn create_subscription(&self, subscription: BillingSubscriptionState) -> Result<BillingSubscription> {
        let mut sql = Sql::insert_into("billingSubscriptions", |columns| set_state(columns, subscription));
        sql.push(" returning *");
        BillingSubscription::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn create_status_change(&self, change: NewBillingStatusChange) -> Result<()> {
        self.db.run(&insert_status_changes(vec![change])).await.map(|_| ())
    }

    pub async fn get_subscription_for_update(
        &self,
        provider: BillingProviderName,
        provider_subscription_id: &str,
    ) -> Result<Option<BillingSubscription>> {
        let sql = "select * from \"billingSubscriptions\" \
             where \"provider\" = $1 and \"providerSubscriptionId\" = $2 for update";
        self.find(sql, &params![provider.as_str(), provider_subscription_id]).await
    }

    async fn find(&self, sql: &str, params: &[SqlParam]) -> Result<Option<BillingSubscription>> {
        self.db.query(sql, params).await?.first().map(BillingSubscription::from_row).transpose()
    }

    pub async fn get_provider_event(
        &self,
        provider: BillingProviderName,
        provider_event_id: &str,
    ) -> Result<Option<BillingProviderEvent>> {
        let sql = "select * from \"billingProviderEvents\" where \"provider\" = $1 and \"providerEventId\" = $2";
        let found = self.db.query(sql, &params![provider.as_str(), provider_event_id]).await?;
        found.first().map(BillingProviderEvent::from_row).transpose()
    }

    pub async fn get_latest_subscription(&self, billing_customer_id: &str) -> Result<Option<BillingSubscription>> {
        let sql = "select * from \"billingSubscriptions\" where \"billingCustomerId\" = $1 \
             order by \"endedAt\" IS NULL desc, \"startedAt\" desc limit $2";
        self.find(sql, &params![billing_customer_id, 1]).await
    }

    pub async fn get_latest_subscription_by_user(&self, user_id: &str) -> Result<Option<BillingSubscription>> {
        let sql = "select \"billingSubscriptions\".* from \"billingSubscriptions\" \
             inner join \"billingCustomers\" on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" \
             where \"billingCustomers\".\"userId\" = $1 \
             order by \"billingSubscriptions\".\"endedAt\" IS NULL desc, \"billingSubscriptions\".\"startedAt\" desc \
             limit $2";
        self.find(sql, &params![user_id, 1]).await
    }

    pub async fn get_subscriptions_to_reconcile(&self, since: JsDate) -> Result<Vec<BillingSubscriptionWithCustomer>> {
        let sql = "select \"billingSubscriptions\".*, \"billingCustomers\".\"userId\", \
             \"billingCustomers\".\"providerCustomerId\" from \"billingSubscriptions\" \
             inner join \"billingCustomers\" on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" \
             where (\"billingSubscriptions\".\"endedAt\" is null or \"billingSubscriptions\".\"endedAt\" >= $1)";
        self.db.query(sql, &[since.into()]).await?.collect()
    }

    pub async fn count_open_by_status(&self) -> Result<Vec<OpenSubscriptions>> {
        let sql = "select \"status\", count(*) as \"count\" from \"billingSubscriptions\" \
             where \"endedAt\" is null group by \"status\"";
        let rows = self.db.query(sql, &[]).await?.rows;
        rows.into_iter()
            .map(|mut row| {
                let count = number_in(&row, "count");
                Ok(OpenSubscriptions { status: FromJs::from_js(row.take("status").unwrap_or_default())?, count })
            })
            .collect()
    }

    pub async fn get_active_subscriber_usage(&self) -> Result<Vec<SubscriberUsage>> {
        const USAGE: &str = "select \"billingCustomers\".\"userId\", \"billingSubscriptions\".\"providerPriceId\", \
             \"usage\".\"billableBytes\", \"usage\".\"storedBytes\" from \"billingSubscriptions\" \
             inner join \"billingCustomers\" on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" \
             inner join lateral (select sum(\"connectionMetrics\".\"billableBytes\") as \"billableBytes\", \
             sum(\"connectionMetrics\".\"sizeBytes\") as \"storedBytes\" from \"connections\" \
             inner join \"connectionMetrics\" on \"connectionMetrics\".\"connectionId\" = \"connections\".\"id\" \
             where (\"connections\".\"userId\" = \"billingCustomers\".\"userId\" or \"connections\".\"userId\" in \
             (select \"billingAccountMembers\".\"userId\" from \"billingAccountMembers\" \
             inner join \"billingAccounts\" on \"billingAccounts\".\"id\" = \"billingAccountMembers\".\"billingAccountId\" \
             where \"billingAccounts\".\"ownerId\" = \"billingCustomers\".\"userId\"))) as \"usage\" on true \
             where \"billingSubscriptions\".\"status\" = $1 and \"billingSubscriptions\".\"endedAt\" is null \
             and \"billingCustomers\".\"userId\" is not null";
        let rows = self.db.query(USAGE, &[BillingStatus::Active.as_str().into()]).await?.rows;
        rows.into_iter()
            .map(|mut row| {
                let (billable_bytes, stored_bytes) = (number_in(&row, "billableBytes"), number_in(&row, "storedBytes"));
                Ok(SubscriberUsage {
                    user_id: FromJs::from_js(row.take("userId").unwrap_or_default())?,
                    provider_price_id: FromJs::from_js(row.take("providerPriceId").unwrap_or_default())?,
                    billable_bytes,
                    stored_bytes,
                })
            })
            .collect()
    }

    pub async fn get_statements(&self, billing_customer_id: &str) -> Result<Vec<CustomerStatement>> {
        const STATEMENTS: &str = "select \"billingStatements\".*, \"billingSubscriptions\".\"currentPeriodStart\", \
             \"billingSubscriptions\".\"cancelAt\", \"billingSubscriptions\".\"endedAt\" from \"billingStatements\" \
             inner join \"billingSubscriptions\" \
             on \"billingSubscriptions\".\"id\" = \"billingStatements\".\"billingSubscriptionId\" \
             where \"billingSubscriptions\".\"billingCustomerId\" = $1 order by \"billingStatements\".\"periodStart\" desc";
        let rows = self.db.query(STATEMENTS, &[billing_customer_id.into()]).await?.rows;
        let amounts = ["megabyteMonths", "subtotal", "tax", "total"];
        rows.into_iter().map(|row| CustomerStatement::from_row(with_numbers(row, &amounts))).collect()
    }

    pub async fn get_statement_periods_before(
        &self,
        billing_subscription_id: &str,
        before: JsDate,
    ) -> Result<Vec<StatementPeriod>> {
        let sql = "select \"periodStart\", \"periodEnd\", \"status\", \"total\" from \"billingStatements\" \
             where \"billingSubscriptionId\" = $1 and \"periodEnd\" <= $2 order by \"periodStart\"";
        self.db.query(sql, &params![billing_subscription_id, before]).await?.collect()
    }

    pub async fn get_paid_statements_missing_paid_at(
        &self,
        provider: BillingProviderName,
        limit: f64,
    ) -> Result<Vec<PaidStatement>> {
        let sql = "select \"providerInvoiceId\" from \"billingStatements\" \
             where \"provider\" = $1 and \"status\" = $2 and \"paidAt\" is null \
             order by \"paidAtCheckedAt\" asc nulls first, \"syncedAt\", \"id\" limit $3";
        self.db.query(sql, &params![provider.as_str(), "paid", limit]).await?.collect()
    }

    pub async fn set_statement_paid_at(
        &self,
        provider: BillingProviderName,
        provider_invoice_id: &str,
        paid_at: JsDate,
    ) -> Result<()> {
        let sql = "update \"billingStatements\" set \"paidAt\" = $1 \
             where \"provider\" = $2 and \"providerInvoiceId\" = $3 and \"status\" = $4 and \"paidAt\" is null";
        self.db.query(sql, &params![paid_at, provider.as_str(), provider_invoice_id, "paid"]).await.map(|_| ())
    }

    pub async fn mark_paid_at_checked(&self, provider: BillingProviderName, provider_invoice_id: &str) -> Result<()> {
        let sql = "update \"billingStatements\" set \"paidAtCheckedAt\" = now() \
             where \"provider\" = $1 and \"providerInvoiceId\" = $2";
        self.db.query(sql, &params![provider.as_str(), provider_invoice_id]).await.map(|_| ())
    }

    pub async fn get_customer_statement(
        &self,
        billing_customer_id: &str,
        provider_invoice_id: &str,
    ) -> Result<Option<StatementStatus>> {
        let sql = "select \"billingStatements\".\"status\", \"billingStatements\".\"provider\" from \"billingStatements\" \
             inner join \"billingSubscriptions\" \
             on \"billingSubscriptions\".\"id\" = \"billingStatements\".\"billingSubscriptionId\" \
             where \"billingSubscriptions\".\"billingCustomerId\" = $1 \
             and \"billingStatements\".\"providerInvoiceId\" = $2";
        let found = self.db.query(sql, &params![billing_customer_id, provider_invoice_id]).await?;
        found.first().map(StatementStatus::from_row).transpose()
    }

    pub async fn record_staff_action(&self, user_id: &str, detail: JsValue) -> Result<()> {
        let sql = "insert into \"auditLog\" (\"action\", \"userId\", \"detail\") values ($1, $2, $3)";
        let action = SqlParam::from(AuditAction::BillingAdmin.as_str());
        self.db.query(sql, &[action, user_id.into(), SqlParam::json(&detail)?]).await.map(|_| ())
    }

    pub async fn get_statement_period(
        &self,
        billing_subscription_id: &str,
        at: JsDate,
    ) -> Result<Option<PeriodBounds>> {
        let sql = "select \"periodStart\", \"periodEnd\" from \"billingStatements\" \
             where \"billingSubscriptionId\" = $1 and \"periodStart\" <= $2 and \"periodEnd\" > $3";
        let found = self.db.query(sql, &params![billing_subscription_id, at, at]).await?;
        found.first().map(PeriodBounds::from_row).transpose()
    }

    pub async fn update_subscription(&self, id: &str, state: BillingSubscriptionState) -> Result<BillingSubscription> {
        let mut sql = Sql::update("billingSubscriptions", |columns| set_state(columns, state));
        sql.filter_eq("id", id).push(" returning *");
        BillingSubscription::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn save_statement(&self, statement: NewBillingStatement) -> Result<()> {
        const SAVE: &str = "insert into \"billingStatements\" (\"billingSubscriptionId\", \"provider\", \
             \"providerInvoiceId\", \"status\", \"periodStart\", \"periodEnd\", \"megabyteMonths\", \"subtotal\", \
             \"tax\", \"total\", \"currency\", \"documentUrl\", \"paidAt\", \"syncedAt\") \
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) \
             on conflict (\"provider\", \"providerInvoiceId\") do update set \"status\" = \"excluded\".\"status\", \
             \"megabyteMonths\" = \"excluded\".\"megabyteMonths\", \"subtotal\" = \"excluded\".\"subtotal\", \
             \"tax\" = \"excluded\".\"tax\", \"total\" = \"excluded\".\"total\", \
             \"documentUrl\" = \"excluded\".\"documentUrl\", \"paidAt\" = \"excluded\".\"paidAt\", \
             \"syncedAt\" = \"excluded\".\"syncedAt\" where \"billingStatements\".\"syncedAt\" < $15";
        let params = params![
            statement.billing_subscription_id,
            statement.provider.as_str(),
            statement.provider_invoice_id,
            statement.status,
            statement.period_start,
            statement.period_end,
            statement.megabyte_months,
            statement.subtotal,
            statement.tax,
            statement.total,
            statement.currency,
            statement.document_url,
            statement.paid_at,
            statement.synced_at,
            statement.synced_at,
        ];
        self.db.query(SAVE, &params).await.map(|_| ())
    }

    pub async fn inactivate_payment_failed(&self, failed_before: JsDate, reason: &str) -> Result<f64> {
        self.db
            .in_transaction(|trx| async move {
                let sql = "update \"billingSubscriptions\" set \"status\" = $1, \"inactiveReason\" = $2 \
                     where \"status\" = $3 and \"paymentFailedAt\" <= $4 returning \"id\"";
                let params = params![
                    BillingStatus::Inactive.as_str(),
                    BillingInactiveReason::PaymentFailed.as_str(),
                    BillingStatus::Active.as_str(),
                    failed_before,
                ];
                let inactivated = trx.query(sql, &params).await?.rows;
                let changes = inactivated.into_iter().map(|mut row| {
                    Ok(NewBillingStatusChange {
                        billing_subscription_id: FromJs::from_js(row.take("id").unwrap_or_default())?,
                        from_status: Some(BillingStatus::Active),
                        to_status: BillingStatus::Inactive,
                        reason: reason.to_owned(),
                    })
                });
                let changes = changes.collect::<Result<Vec<_>>>()?;
                let count = changes.len() as f64;
                if !changes.is_empty() {
                    trx.run(&insert_status_changes(changes)).await?;
                }
                Ok(count)
            })
            .await
    }
}

fn insert_status_changes(changes: Vec<NewBillingStatusChange>) -> Sql {
    let rows = changes.into_iter().map(|change| {
        let mut columns = Columns::default();
        columns.set("billingSubscriptionId", change.billing_subscription_id);
        columns.set("fromStatus", change.from_status.map(|status| status.as_str()));
        columns.set("toStatus", change.to_status.as_str());
        columns.set("reason", change.reason);
        columns
    });
    Sql::insert_rows("billingStatusChanges", rows.collect())
}

fn set_state(columns: &mut Columns, state: BillingSubscriptionState) {
    let inactive_reason = state.inactive_reason.defined().map(|reason| reason.map(|reason| reason.as_str()));
    columns.set("providerSubscriptionId", state.provider_subscription_id);
    columns.set("providerPriceId", state.provider_price_id);
    columns.set("route", state.route.as_str());
    columns.set("status", state.status.as_str());
    columns.set_defined("inactiveReason", inactive_reason);
    columns.set("currency", state.currency);
    columns.set("startedAt", state.started_at);
    columns.set("currentPeriodStart", state.current_period_start);
    columns.set("currentPeriodEnd", state.current_period_end);
    columns.set_defined("cancelAt", state.cancel_at.defined());
    columns.set_defined("endedAt", state.ended_at.defined());
    columns.set_defined("billingCountry", state.billing_country.defined());
    columns.set("provider", state.provider.as_str());
    columns.set_defined("paymentFailedAt", state.payment_failed_at.defined());
    columns.set("syncedAt", state.synced_at);
    columns.set_defined("billingCustomerId", state.billing_customer_id.defined());
}
