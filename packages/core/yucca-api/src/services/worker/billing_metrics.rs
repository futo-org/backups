use std::sync::{Mutex, PoisonError};

use backups_shared::logger::LoggerRepository;
use component::{CronJob, Ctx, Result, component};
use futures::{join, try_join};
use indexmap::{IndexMap, IndexSet};
use js_compat::intl::currency_digits;
use js_compat::numbers::round;
use js_compat::{JsDate, JsObject, stringify};
use telemetry::{Gauge, MetricOptions, MetricService};

use crate::constants::MB;
use crate::env::{Env, NodeEnv};
use crate::repositories::billing_entitlement::BillingEntitlementRepository;
use crate::repositories::billing_metrics::{
    BillingMetricsRepository, FreeStorage, IssuedStorageCredits, NoticeCount, OpenSubscription, OutstandingStatements,
    RecentStatements, SubscriptionsInState, UpcomingCounts, UsageReportingHealth,
};
use crate::repositories::billing_provider::{BillingProviderRepository, ProviderCurrentPrice};
use crate::repositories::billing_subscription::{BillingSubscriptionRepository, SubscriberUsage};
use crate::schema::enums::{BillingInactiveReason, BillingNoticeKind, BillingStatus};
use crate::services::billing::BillingService;
use crate::utils::billing::estimate_monthly_cost;
use crate::utils::entitlement::{chargeable_bytes, entitlement_at, waives_minimum};
use crate::utils::js::{from_js_error, max};

const SUBSCRIPTION_STATES: [&str; 6] = ["active", "past_due", "cancel_scheduled", "incomplete", "paused", "inactive"];
const STATUSES: [BillingStatus; 3] = [BillingStatus::New, BillingStatus::Active, BillingStatus::Inactive];
const ENDED_REASONS: [Option<BillingInactiveReason>; 3] =
    [Some(BillingInactiveReason::PaymentFailed), Some(BillingInactiveReason::Cancelled), None];
const OUTSTANDING_STATUSES: [&str; 2] = ["open", "uncollectible"];
const NOTICE_KINDS: [BillingNoticeKind; 9] = [
    BillingNoticeKind::CreditsLow,
    BillingNoticeKind::CreditsExhausted,
    BillingNoticeKind::AllowanceExceeded,
    BillingNoticeKind::Enabled,
    BillingNoticeKind::Reminder,
    BillingNoticeKind::PaymentFailed,
    BillingNoticeKind::PaymentPaused,
    BillingNoticeKind::CancellationScheduled,
    BillingNoticeKind::CancellationEnded,
];

type Series = Vec<(f64, JsObject)>;
type Totals = IndexMap<String, f64>;

fn to_major_units(minor_units: f64, currency: &str) -> Result<f64> {
    let digits = currency_digits(currency).map_err(from_js_error)?;
    Ok(minor_units / 10f64.powi(digits as i32))
}

fn subscription_state(row: &SubscriptionsInState) -> &'static str {
    match row.status {
        BillingStatus::New => "incomplete",
        BillingStatus::Inactive if row.inactive_reason == Some(BillingInactiveReason::PaymentFailed) => "paused",
        BillingStatus::Inactive => "inactive",
        BillingStatus::Active if row.past_due => "past_due",
        BillingStatus::Active if row.cancelling => "cancel_scheduled",
        BillingStatus::Active => "active",
    }
}

fn add_to(totals: &mut Totals, key: &str, value: f64) {
    *totals.entry(key.to_owned()).or_insert(0.0) += value;
}

fn in_currency(currency: &str) -> JsObject {
    JsObject::new().with("currency", currency)
}

fn in_major_units(totals: Totals) -> Result<Series> {
    let to_entry = |(currency, value): (String, f64)| Ok((to_major_units(value, &currency)?, in_currency(&currency)));
    totals.into_iter().map(to_entry).collect()
}

/// A gauge whose series change from one run to the next. One that is gone is reported as zero from then on.
struct SeriesGauge {
    gauge: Gauge,
    reported: Mutex<IndexMap<String, JsObject>>,
}

impl SeriesGauge {
    fn record(&self, series: Series) {
        let with_key = |(value, attributes): (f64, JsObject)| {
            (stringify(&attributes.clone().into()).unwrap_or_default(), (value, attributes))
        };
        let current: IndexMap<String, (f64, JsObject)> = series.into_iter().map(with_key).collect();
        let mut reported = self.reported.lock().unwrap_or_else(PoisonError::into_inner);
        for (_, attributes) in reported.iter().filter(|(key, _)| !current.contains_key(*key)) {
            self.gauge.record(0.0, Some(attributes.clone()));
        }
        for (key, (value, attributes)) in current {
            self.gauge.record(value, Some(attributes.clone()));
            reported.insert(key, attributes);
        }
    }
}

struct FreeStorageGauges {
    info: SeriesGauge,
    claims: SeriesGauge,
    payers: SeriesGauge,
    granted: SeriesGauge,
    covered: SeriesGauge,
    stored: SeriesGauge,
}

struct Gauges {
    open_subscriptions: Gauge,
    subscription_states: Gauge,
    ended_subscriptions: Gauge,
    renewals: Gauge,
    cancellations: Gauge,
    customers: Gauge,
    free_storage: FreeStorageGauges,
    entitled_users: Gauge,
    outstanding_statements: SeriesGauge,
    outstanding_amount: SeriesGauge,
    statement_amount: SeriesGauge,
    unreported_usage_days: Gauge,
    unreported_usage_age: Gauge,
    usage_report_failures: Gauge,
    credit_amounts: SeriesGauge,
    notices_day: Gauge,
    notices_month: Gauge,
    period_estimate: SeriesGauge,
    carried_over_amount: SeriesGauge,
    carried_over_subscriptions: SeriesGauge,
    paying_storage: Gauge,
    expected_monthly_revenue: Gauge,
}

impl Gauges {
    fn new(metric_service: &MetricService) -> Self {
        let gauge = |name, description: &str| {
            metric_service.get_gauge(name, Some(MetricOptions { description: Some(description.into()) }))
        };
        let series = |name, description| SeriesGauge { gauge: gauge(name, description), reported: Mutex::default() };
        Self {
            open_subscriptions: gauge("billing_subscriptions", "Subscriptions that have not ended, by status"),
            subscription_states: gauge(
                "billing_subscription_states",
                "Subscriptions that have not ended, by state: active, past_due (payment failed, in grace), \
                 cancel_scheduled, incomplete (first payment), paused (grace over) or inactive",
            ),
            ended_subscriptions: gauge(
                "billing_subscriptions_ended_30d",
                "Subscriptions that ended in the last 30 days, by inactive reason",
            ),
            renewals: gauge(
                "billing_renewals_next_7d",
                "Active subscriptions with no cancellation whose billing period ends in the next 7 days",
            ),
            cancellations: gauge(
                "billing_cancellations_next_7d",
                "Subscriptions with a cancellation taking effect in the next 7 days",
            ),
            customers: gauge("billing_customers", "Billing customers created with the provider"),
            free_storage: FreeStorageGauges {
                info: series("billing_free_storage_info", "Current free storage sources and their display names"),
                claims: series(
                    "billing_free_storage_claims",
                    "All claims, including revoked and deleted accounts, per offer",
                ),
                payers: series(
                    "billing_free_storage_payers",
                    "Payers currently attributed to each allowance source, including empty accounts",
                ),
                granted: series(
                    "billing_free_storage_granted_bytes",
                    "Effective finite storage allowances, excluding unlimited grants",
                ),
                covered: series(
                    "billing_free_storage_covered_bytes",
                    "Current billable storage covered by allowances, excluding the included plan storage for \
                     base-price bonuses",
                ),
                stored: series(
                    "billing_free_storage_stored_bytes",
                    "Actual stored bytes for attributed payers, including family members and excess storage",
                ),
            },
            entitled_users: gauge(
                "billing_entitled_users",
                "Users whose payer has a storage allowance in force, including users above the allowance",
            ),
            outstanding_statements: series(
                "billing_statements_outstanding",
                "Open or uncollectible statements, by currency and status",
            ),
            outstanding_amount: series(
                "billing_statements_outstanding_amount",
                "Total of open or uncollectible statements, tax included, in the currency's major unit",
            ),
            statement_amount: series(
                "billing_statements_amount_30d",
                "Total of statements paid, or otherwise whose period ended, in the last 30 days, tax included, in the \
                 currency's major unit, by status",
            ),
            unreported_usage_days: gauge(
                "billing_usage_unreported_days",
                "Daily usage records not yet reported to the provider",
            ),
            unreported_usage_age: gauge(
                "billing_usage_unreported_oldest_age_seconds",
                "Seconds since the oldest unreported usage record was recorded, zero when all are reported",
            ),
            usage_report_failures: gauge(
                "billing_usage_report_failures",
                "Unreported usage records whose last report to the provider failed",
            ),
            credit_amounts: series(
                "billing_storage_credit_megabyte_months",
                "One-time storage credits on existing accounts, grouped by offer or direct issue and amount type",
            ),
            notices_day: gauge(
                "billing_notices_recorded_24h",
                "Billing notices recorded in the last 24 hours, by kind, including those recorded without an email",
            ),
            notices_month: gauge(
                "billing_notices_recorded_30d",
                "Billing notices recorded in the last 30 days, by kind, including those recorded without an email",
            ),
            period_estimate: series(
                "billing_current_period_estimate",
                "Charge so far for the open billing periods of subscriptions that have not ended, before tax, minimum \
                 and carried-over usage included, in the currency's major unit",
            ),
            carried_over_amount: series(
                "billing_carried_over_amount",
                "Usage below the minimum charge carried into the open billing periods, before tax, in the currency's \
                 major unit",
            ),
            carried_over_subscriptions: series(
                "billing_carried_over_subscriptions",
                "Subscriptions carrying usage below the minimum charge into their open billing period",
            ),
            paying_storage: gauge(
                "billing_paying_storage_bytes",
                "Actual stored bytes of active payers with a positive expected monthly charge, including family and \
                 allowance usage",
            ),
            expected_monthly_revenue: gauge(
                "billing_expected_monthly_revenue",
                "Monthly run-rate before tax, in the currency's major unit: each active payer's current bytes above \
                 their free allowance at their subscription's price, minimum included",
            ),
        }
    }
}

type Measure = fn(&FreeStorage) -> f64;

#[component]
pub struct BillingMetricsService {
    ctx: Ctx,
    logger: LoggerRepository,
    subscriptions: BillingSubscriptionRepository,
    entitlements: BillingEntitlementRepository,
    provider: BillingProviderRepository,
    metrics: BillingMetricsRepository,
    billing: BillingService,
    gauges: Gauges,
    reported_currencies: Mutex<IndexSet<String>>,
}

#[component]
impl BillingMetricsService {
    #[allow(clippy::too_many_arguments, reason = "the constructor of the original")]
    pub fn new(
        ctx: Ctx,
        logger: LoggerRepository,
        subscriptions: BillingSubscriptionRepository,
        entitlements: BillingEntitlementRepository,
        provider: BillingProviderRepository,
        metrics: BillingMetricsRepository,
        billing: BillingService,
        metric_service: MetricService,
    ) -> Self {
        let gauges = Gauges::new(&metric_service);
        let reported_currencies = Mutex::default();
        Self { ctx, logger, subscriptions, entitlements, provider, metrics, billing, gauges, reported_currencies }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![
            CronJob::new(CronJob::EVERY_5_MINUTES, self, |service| async move { service.sync().await }),
            CronJob::new(CronJob::EVERY_HOUR, self, |service| async move { service.sync_open_periods().await }),
        ]
    }

    pub async fn on_application_bootstrap(&self) -> Result<()> {
        if Env::new(&self.ctx).node_env() == NodeEnv::Development {
            self.sync().await?;
            self.sync_open_periods().await?;
        }
        Ok(())
    }

    pub async fn sync(&self) -> Result<()> {
        let now = self.ctx.now();
        join!(
            self.sync_subscriptions(),
            self.attempt("measure free storage", self.sync_free_storage(now)),
            self.attempt("estimate monthly revenue", self.sync_expected_revenue()),
            self.attempt("count billing subscription states", self.sync_subscription_states(now)),
            self.attempt("count billing customers", self.sync_customers(now)),
            self.attempt("sum billing statements", self.sync_statements(now)),
            self.attempt("read usage reporting health", self.sync_usage_reporting(now)),
            self.attempt("measure storage credits", self.sync_storage_credits(now)),
            self.attempt("count billing notices", self.sync_notices(now)),
        );
        Ok(())
    }

    pub async fn sync_open_periods(&self) -> Result<()> {
        self.attempt("estimate open billing periods", self.estimate_open_periods()).await;
        Ok(())
    }

    async fn attempt(&self, task: &str, operation: impl Future<Output = Result<()>>) {
        if let Err(error) = operation.await {
            self.logger.error_cause(&error, &format!("Failed to {task}; skipping"));
        }
    }

    async fn estimate_open_periods(&self) -> Result<()> {
        let mut estimates = Totals::new();
        let mut carried_amounts = Totals::new();
        let mut carried_counts = Totals::new();
        for subscription in self.metrics.get_open_subscriptions().await? {
            let OpenSubscription { id, currency, current_period_start, current_period_end, .. } = subscription;
            let estimate = self.billing.estimate(&id, current_period_start, current_period_end).await?;
            add_to(&mut estimates, &currency, estimate.amount);
            add_to(&mut carried_amounts, &currency, estimate.carried_over_amount);
            let is_carrying = estimate.carried_over_periods > 0.0;
            add_to(&mut carried_counts, &currency, f64::from(u8::from(is_carrying)));
        }

        self.gauges.period_estimate.record(in_major_units(estimates)?);
        self.gauges.carried_over_amount.record(in_major_units(carried_amounts)?);
        let counts = carried_counts.into_iter().map(|(currency, count)| (count, in_currency(&currency)));
        self.gauges.carried_over_subscriptions.record(counts.collect());
        Ok(())
    }

    async fn sync_subscriptions(&self) {
        let counts = match self.subscriptions.count_open_by_status().await {
            Ok(counts) => counts,
            Err(error) => {
                return self.logger.error_cause(&error, "Failed to count billing subscriptions; skipping");
            }
        };
        for status in STATUSES {
            let count = counts.iter().find(|row| row.status == status).map_or(0.0, |row| row.count);
            let attributes = JsObject::new().with("status", status.as_str());
            self.gauges.open_subscriptions.record(count, Some(attributes));
        }
    }

    async fn sync_subscription_states(&self, now: JsDate) -> Result<()> {
        let (rows, ended, upcoming) = try_join!(
            self.metrics.count_open_subscriptions_by_state(),
            self.metrics.count_ended_subscriptions(now.plus_days(-30)),
            self.metrics.count_upcoming(now, now.plus_days(7)),
        )?;

        let mut states: IndexMap<&str, f64> = SUBSCRIPTION_STATES.iter().map(|state| (*state, 0.0)).collect();
        for row in &rows {
            *states.entry(subscription_state(row)).or_default() += row.count;
        }
        for (state, count) in states {
            self.gauges.subscription_states.record(count, Some(JsObject::new().with("state", state)));
        }

        for reason in ENDED_REASONS {
            let count = ended.iter().find(|row| row.inactive_reason == reason).map_or(0.0, |row| row.count);
            let name = reason.map_or("none", |reason| reason.as_str());
            self.gauges.ended_subscriptions.record(count, Some(JsObject::new().with("reason", name)));
        }

        let UpcomingCounts { renewals, cancellations } = upcoming;
        self.gauges.renewals.record(renewals, None);
        self.gauges.cancellations.record(cancellations, None);
        Ok(())
    }

    async fn sync_customers(&self, now: JsDate) -> Result<()> {
        let (customers, entitled_users) =
            try_join!(self.metrics.count_customers(), self.metrics.count_entitled_users(now))?;
        self.gauges.customers.record(customers, None);
        self.gauges.entitled_users.record(entitled_users, None);
        Ok(())
    }

    async fn sync_statements(&self, now: JsDate) -> Result<()> {
        let (outstanding, recent) = try_join!(
            self.metrics.sum_outstanding_statements(),
            self.metrics.sum_recent_statements(now.plus_days(-30), now),
        )?;

        let labels = |currency: &str, status: &str| in_currency(currency).with("status", status);
        let currencies: IndexSet<&str> = outstanding.iter().map(|row| row.currency.as_str()).collect();
        let mut counts = Series::new();
        let mut totals = Vec::new();
        for (currency, status) in
            currencies.iter().flat_map(|currency| OUTSTANDING_STATUSES.map(|status| (*currency, status)))
        {
            let row = outstanding.iter().find(|row| row.currency == currency && row.status == status);
            let (count, total) = row.map_or((0.0, 0.0), |OutstandingStatements { count, total, .. }| (*count, *total));
            counts.push((count, labels(currency, status)));
            totals.push((currency, status, total));
        }

        self.gauges.outstanding_statements.record(counts);
        let to_amount = |(currency, status, total)| Ok((to_major_units(total, currency)?, labels(currency, status)));
        self.gauges.outstanding_amount.record(totals.into_iter().map(to_amount).collect::<Result<_>>()?);
        let to_amount = |row: &RecentStatements| {
            Ok((to_major_units(row.total, &row.currency)?, labels(&row.currency, &row.status)))
        };
        self.gauges.statement_amount.record(recent.iter().map(to_amount).collect::<Result<_>>()?);
        Ok(())
    }

    async fn sync_usage_reporting(&self, now: JsDate) -> Result<()> {
        let UsageReportingHealth { unreported, failing, oldest_created_at } =
            self.metrics.get_usage_reporting_health().await?;
        self.gauges.unreported_usage_days.record(unreported, None);
        self.gauges.usage_report_failures.record(failing, None);
        let seconds_since = |at: JsDate| round((now.millis() - at.millis()) as f64 / 1000.0);
        self.gauges.unreported_usage_age.record(max(0.0, oldest_created_at.map_or(0.0, seconds_since)), None);
        Ok(())
    }

    async fn sync_storage_credits(&self, now: JsDate) -> Result<()> {
        let credits = self.metrics.storage_credits(now).await?;
        let amounts = credits.iter().flat_map(|IssuedStorageCredits { id, issued, spent, available }| {
            [("issued", *issued), ("spent", *spent), ("available", *available)]
                .map(|(kind, amount)| (amount, JsObject::new().with("offer_id", id.as_str()).with("kind", kind)))
        });
        self.gauges.credit_amounts.record(amounts.collect());
        Ok(())
    }

    async fn sync_notices(&self, now: JsDate) -> Result<()> {
        let (day, month) = try_join!(
            self.metrics.count_notices_by_kind(now.plus_days(-1)),
            self.metrics.count_notices_by_kind(now.plus_days(-30)),
        )?;
        let count = |rows: &[NoticeCount], kind| rows.iter().find(|row| row.kind == kind).map_or(0.0, |row| row.count);
        for kind in NOTICE_KINDS {
            let attributes = JsObject::new().with("kind", kind.as_str());
            self.gauges.notices_day.record(count(&day, kind), Some(attributes.clone()));
            self.gauges.notices_month.record(count(&month, kind), Some(attributes));
        }
        Ok(())
    }

    async fn sync_free_storage(&self, now: JsDate) -> Result<()> {
        let included_bytes = Env::new(&self.ctx).billing_minimum_megabyte_months() * MB;
        let rows = self.metrics.free_storage(now, included_bytes).await?;
        let labels =
            |row: &FreeStorage| JsObject::new().with("source", row.source.as_str()).with("offer_id", row.id.as_str());
        let measures: [(&SeriesGauge, Measure); 5] = [
            (&self.gauges.free_storage.claims, |row| row.claims),
            (&self.gauges.free_storage.payers, |row| row.payers),
            (&self.gauges.free_storage.granted, |row| row.granted),
            (&self.gauges.free_storage.covered, |row| row.covered),
            (&self.gauges.free_storage.stored, |row| row.stored),
        ];
        for (gauge, measure) in measures {
            gauge.record(rows.iter().map(|row| (measure(row), labels(row))).collect());
        }
        let names = rows.iter().map(|row| (1.0, labels(row).with("offer", row.name.as_str())));
        self.gauges.free_storage.info.record(names.collect());
        Ok(())
    }

    fn reported_currencies(&self) -> std::sync::MutexGuard<'_, IndexSet<String>> {
        self.reported_currencies.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn sync_expected_revenue(&self) -> Result<()> {
        if !self.provider.is_enabled() {
            return Ok(());
        }

        let now = self.ctx.now();
        let subscribers = self.subscriptions.get_active_subscriber_usage().await?;
        let user_ids: Vec<String> = subscribers.iter().map(|subscriber| subscriber.user_id.clone()).collect();
        let grants = self.entitlements.get_grants(&user_ids).await?;
        let mut prices: IndexMap<String, ProviderCurrentPrice> = IndexMap::new();
        let configured = self.provider.get_current_price(None).await?;
        let mut revenue: Totals =
            self.reported_currencies().iter().cloned().chain([configured.currency]).map(|name| (name, 0.0)).collect();

        let mut storage = Totals::new();
        for SubscriberUsage { user_id, provider_price_id, billable_bytes, stored_bytes } in subscribers {
            let grants = grants.get(&user_id).map(Vec::as_slice).unwrap_or_default();
            let entitlement = entitlement_at(grants, now);
            let excess = chargeable_bytes(billable_bytes, entitlement.as_ref());
            if waives_minimum(billable_bytes, entitlement.as_ref()) {
                continue;
            }

            if !prices.contains_key(&provider_price_id) {
                let price = self.provider.get_current_price(Some(&provider_price_id)).await?;
                prices.insert(provider_price_id.clone(), price);
            }
            let ProviderCurrentPrice { per_terabyte_month, currency } = &prices[&provider_price_id];
            let amount = estimate_monthly_cost(&self.ctx, excess, per_terabyte_month);
            add_to(&mut revenue, currency, amount);
            if amount > 0.0 {
                add_to(&mut storage, currency, stored_bytes);
            }
        }

        for (currency, amount) in revenue {
            self.reported_currencies().insert(currency.clone());
            let attributes = in_currency(&currency);
            let amount = to_major_units(amount, &currency)?;
            self.gauges.expected_monthly_revenue.record(amount, Some(attributes.clone()));
            let stored_bytes = storage.get(&currency).copied().unwrap_or(0.0);
            self.gauges.paying_storage.record(stored_bytes, Some(attributes));
        }
        Ok(())
    }
}
