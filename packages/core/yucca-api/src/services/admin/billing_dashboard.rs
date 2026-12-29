use component::{Ctx, Model, Promise, Result, component};
use futures::future::{join_all, try_join_all};
use futures::try_join;
use indexmap::{IndexMap, IndexSet};
use js_compat::JsDate;
use js_compat::collation::locale_compare;

use crate::constants::{BILLING_DELETION_DAYS, BILLING_GRACE_PERIOD_DAYS, BILLING_RETENTION_DAYS};
use crate::env::Env;
use crate::repositories::billing_dashboard::{
    BillingDashboardRepository, CurrentPeriodUsage, DashboardSubscription, DashboardSubscriptionWithInactivity,
    DashboardSubscriptionWithUsage, LatestNotice, OutstandingStatement, RecentNotice, StatementTotals,
    SubscriptionCounts, UnreportedUsageSummary, WithTotal,
};
use crate::repositories::billing_metrics::NoticeCount;
use crate::repositories::billing_provider::{BillingProviderRepository, ProviderPaymentFailure};
use crate::schema::enums::{BillingInactiveReason, BillingStatus};
use crate::services::billing::BillingService;
use crate::types::billing::CarriedOver;
use crate::utils::billing::{is_backup_allowed, is_payment_failed};
use crate::utils::entitlement::is_covered;
use crate::utils::js::{non_empty, unique};
use crate::utils::usage_math::{DayUsage, amount_for_megabyte_months, charged_megabyte_months};

const PAGE: usize = 50;
const RECENT_DAYS: i64 = 30;
const RENEWAL_DAYS: i64 = 7;
const STALE_USAGE_DAYS: i64 = 2;
const CARRY_BATCH: usize = 100;
const PROVIDER_LOOKUPS: usize = 20;

#[derive(Clone, Debug, Model)]
pub struct SubscriptionRef {
    pub subscription_id: String,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub currency: String,
}

macro_rules! refers_from {
    ($($row:ident),*) => {
        $(impl From<$row> for SubscriptionRef {
            fn from(row: $row) -> Self {
                Self {
                    subscription_id: row.subscription_id,
                    user_id: row.user_id,
                    email: row.email,
                    status: row.status,
                    inactive_reason: row.inactive_reason,
                    currency: row.currency,
                }
            }
        })*
    };
}

refers_from!(DashboardSubscription, DashboardSubscriptionWithInactivity, DashboardSubscriptionWithUsage);

#[derive(Clone, Debug, Model)]
pub struct PaymentFailureRow {
    #[model(flatten)]
    pub subscription: SubscriptionRef,
    pub payment_failed_at: Option<JsDate>,
    pub pauses_at: Option<JsDate>,
    pub inactive_since: Option<JsDate>,
}

impl From<DashboardSubscriptionWithInactivity> for PaymentFailureRow {
    fn from(row: DashboardSubscriptionWithInactivity) -> Self {
        let failed_at = row.payment_failed_at.filter(|_| row.status == BillingStatus::Active);
        Self {
            payment_failed_at: row.payment_failed_at,
            pauses_at: failed_at.map(|failed_at| failed_at.plus_days(BILLING_GRACE_PERIOD_DAYS)),
            inactive_since: row.inactive_since,
            subscription: row.into(),
        }
    }
}

#[derive(Clone, Debug, Model)]
pub struct UnreportedRow {
    #[model(flatten)]
    pub subscription: SubscriptionRef,
    pub days: f64,
    pub oldest_day: JsDate,
    pub report_attempts: f64,
    pub last_report_error: Option<String>,
}

impl From<DashboardSubscriptionWithUsage> for UnreportedRow {
    fn from(mut row: DashboardSubscriptionWithUsage) -> Self {
        Self {
            days: row.days,
            oldest_day: row.oldest_day,
            report_attempts: row.report_attempts,
            last_report_error: row.last_report_error.take(),
            subscription: row.into(),
        }
    }
}

#[derive(Clone, Debug, Model)]
pub struct PeriodRow {
    #[model(flatten)]
    pub subscription: SubscriptionRef,
    pub current_period_end: JsDate,
    pub cancel_at: Option<JsDate>,
    pub ended_at: Option<JsDate>,
}

impl From<DashboardSubscription> for PeriodRow {
    fn from(row: DashboardSubscription) -> Self {
        Self {
            current_period_end: row.current_period_end,
            cancel_at: row.cancel_at,
            ended_at: row.ended_at,
            subscription: row.into(),
        }
    }
}

#[derive(Clone, Debug, Model)]
pub struct CarriedOverRow {
    #[model(flatten)]
    pub subscription: SubscriptionRef,
    pub periods: f64,
    pub megabyte_months: f64,
    pub amount: f64,
    pub current_period_end: JsDate,
}

#[derive(Clone, Debug, Model)]
pub struct RetentionRow {
    #[model(flatten)]
    pub subscription: SubscriptionRef,
    pub stopped_at: JsDate,
    pub kept_until: JsDate,
    pub deleted_by: JsDate,
    pub last_notice: Option<LatestNotice>,
}

#[derive(Clone, Debug, Model)]
pub struct CurrencyTotals {
    pub currency: String,
    pub current_period_estimate: f64,
    pub outstanding: f64,
    pub outstanding_count: f64,
    pub paid_recently: f64,
}

#[derive(Clone, Debug, Model)]
pub struct Metering {
    pub stale_after_days: f64,
    pub unreported_days: f64,
    pub stale_days: f64,
    pub failing_days: f64,
    pub oldest_unreported_day: Option<JsDate>,
    pub subscriptions: WithTotal<UnreportedRow>,
}

#[derive(Clone, Debug, Model)]
pub struct Notices {
    pub counts: Vec<NoticeCount>,
    pub recent: WithTotal<RecentNotice>,
}

#[derive(Clone, Debug, Model)]
pub struct BillingOverview {
    pub generated_at: JsDate,
    pub recent_days: f64,
    pub subscriptions: SubscriptionCounts,
    pub customers: f64,
    pub entitled_users: f64,
    pub currencies: Vec<CurrencyTotals>,
    pub outstanding: WithTotal<OutstandingStatement>,
    pub payment_failures: WithTotal<PaymentFailureRow>,
    pub metering: Metering,
    pub carried_over: WithTotal<CarriedOverRow>,
    pub renewals: WithTotal<PeriodRow>,
    pub cancellations: WithTotal<PeriodRow>,
    pub retention: WithTotal<RetentionRow>,
    pub notices: Notices,
}

#[derive(Clone, Debug, Model)]
pub struct PaymentFailureDetails {
    pub subscription_id: String,
    #[model(flatten)]
    pub failure: ProviderPaymentFailure,
}

#[derive(Clone, Debug, Default, Model)]
pub struct PaymentFailureLookups {
    pub enabled: bool,
    pub unavailable: f64,
    pub items: Vec<PaymentFailureDetails>,
}

fn rows_from<T: Into<U>, U>(rows: WithTotal<T>) -> WithTotal<U> {
    WithTotal { total: rows.total, items: rows.items.into_iter().map(Into::into).collect() }
}

fn to_metering(summary: UnreportedUsageSummary, rows: WithTotal<DashboardSubscriptionWithUsage>) -> Metering {
    Metering {
        stale_after_days: STALE_USAGE_DAYS as f64,
        unreported_days: summary.records,
        stale_days: summary.stale,
        failing_days: summary.failing,
        oldest_unreported_day: summary.oldest_day,
        subscriptions: rows_from(rows),
    }
}

#[component]
pub struct BillingDashboardService {
    ctx: Ctx,
    dashboard: BillingDashboardRepository,
    billing: BillingService,
    provider: BillingProviderRepository,
}

#[component]
impl BillingDashboardService {
    pub fn new(
        ctx: Ctx,
        dashboard: BillingDashboardRepository,
        billing: BillingService,
        provider: BillingProviderRepository,
    ) -> Self {
        Self { ctx, dashboard, billing, provider }
    }

    pub async fn get_overview(&self, #[js(optional)] now: Option<JsDate>) -> Result<BillingOverview> {
        let now = now.unwrap_or_else(|| self.ctx.now());
        let recent_since = now.plus_days(-RECENT_DAYS);
        let stale_before = now.plus_days(-STALE_USAGE_DAYS);
        let page = PAGE as f64;
        let (
            subscriptions,
            customers,
            entitled_users,
            current_period_usage,
            statement_totals,
            outstanding,
            payment_failures,
            unreported,
            unreported_subscriptions,
            carried_over,
            renewals,
            cancellations,
            retention,
            notice_counts,
            recent_notices,
        ) = try_join!(
            self.dashboard.get_subscription_counts(recent_since),
            self.dashboard.count_customers(),
            self.dashboard.count_entitled_users(now),
            self.dashboard.get_current_period_usage(),
            self.dashboard.get_statement_totals(recent_since),
            self.dashboard.get_outstanding_statements(page),
            self.dashboard.get_payment_failures(page),
            self.dashboard.get_unreported_usage_summary(stale_before),
            self.dashboard.get_unreported_usage(stale_before, page),
            self.read_to_the_end(|service| async move { service.get_carried_over().await }),
            self.dashboard.get_renewals(now, now.plus_days(RENEWAL_DAYS), page),
            self.dashboard.get_cancellations(recent_since, page),
            self.read_to_the_end(move |service| async move { service.get_retention(now).await }),
            self.dashboard.get_notice_counts(recent_since),
            self.dashboard.get_recent_notices(page),
        )?;

        Ok(BillingOverview {
            generated_at: now,
            recent_days: RECENT_DAYS as f64,
            subscriptions,
            customers,
            entitled_users,
            currencies: self.to_currency_totals(current_period_usage, statement_totals),
            outstanding,
            payment_failures: rows_from(payment_failures),
            metering: to_metering(unreported, unreported_subscriptions),
            carried_over,
            renewals: rows_from(renewals),
            cancellations: rows_from(cancellations),
            retention,
            notices: Notices { counts: notice_counts, recent: recent_notices },
        })
    }

    pub async fn get_payment_failure_details(&self) -> Result<PaymentFailureLookups> {
        if !self.provider.is_enabled() {
            return Ok(PaymentFailureLookups::default());
        }

        let failures = self.dashboard.get_payment_failures(PROVIDER_LOOKUPS as f64).await?;
        let ours: Vec<_> = failures.items.into_iter().filter(|row| row.provider == self.provider.name()).collect();
        let lookups = ours.into_iter().map(|row| async move {
            let failure = self.provider.get_payment_failure(&row.provider_subscription_id).await?;
            Ok(failure.map(|failure| PaymentFailureDetails { subscription_id: row.subscription_id, failure }))
        });
        let results: Vec<Result<_>> = join_all(lookups).await;

        Ok(PaymentFailureLookups {
            enabled: true,
            unavailable: results.iter().filter(|result| result.is_err()).count() as f64,
            items: results.into_iter().filter_map(|result| result.ok().flatten()).collect(),
        })
    }

    fn to_currency_totals(
        &self,
        usage: Vec<CurrentPeriodUsage>,
        statements: Vec<StatementTotals>,
    ) -> Vec<CurrencyTotals> {
        fn total_of(totals: &mut IndexMap<String, CurrencyTotals>, currency: String) -> &mut CurrencyTotals {
            totals.entry(currency).or_insert_with_key(|currency| CurrencyTotals {
                currency: currency.clone(),
                current_period_estimate: 0.0,
                outstanding: 0.0,
                outstanding_count: 0.0,
                paid_recently: 0.0,
            })
        }

        let env = Env::new(&self.ctx);
        let mut totals = IndexMap::new();
        for row in usage {
            let entitled = Some(row.days > 0.0 && row.days == row.entitled_days);
            let charged = charged_megabyte_months(
                &[DayUsage { megabyte_months: row.megabyte_months, entitled, funded: row.funded }],
                env.billing_minimum_megabyte_months(),
                env.billing_minimum_megabyte_months_charge(),
                Some(&row.unit_amount_decimal),
            );
            let amount = amount_for_megabyte_months(charged, &row.unit_amount_decimal);
            total_of(&mut totals, row.currency).current_period_estimate += amount;
        }
        for row in statements {
            let total = total_of(&mut totals, row.currency);
            total.outstanding = row.outstanding;
            total.outstanding_count = row.outstanding_count;
            total.paid_recently = row.paid;
        }

        let mut totals: Vec<_> = totals
            .into_values()
            .filter(|row| row.current_period_estimate > 0.0 || row.outstanding > 0.0 || row.paid_recently > 0.0)
            .collect();
        totals.sort_by(|a, b| locale_compare(&a.currency, &b.currency));
        totals
    }

    /// `Promise.all` lets the reads of a branch go on after another branch failed.
    async fn read_to_the_end<T, F>(&self, read: impl FnOnce(Self) -> F) -> Result<T>
    where
        T: Clone + Send + Sync + 'static,
        F: Future<Output = Result<T>> + Send + 'static,
    {
        Promise::spawn(&self.ctx, read(self.clone())).await
    }

    async fn get_carried_over(&self) -> Result<WithTotal<CarriedOverRow>> {
        let mut carried_over = WithTotal { total: 0.0, items: Vec::new() };
        for offset in (0..).step_by(CARRY_BATCH) {
            let candidates = self.dashboard.get_carry_candidates(CARRY_BATCH as f64, f64::from(offset)).await?;
            let is_last = candidates.len() < CARRY_BATCH;
            let carrying = self.get_carrying_balances(candidates).await?;

            carried_over.total += carrying.len() as f64;
            let room = PAGE - carried_over.items.len();
            carried_over.items.extend(carrying.into_iter().take(room));
            if is_last {
                break;
            }
        }
        Ok(carried_over)
    }

    async fn get_carrying_balances(&self, candidates: Vec<DashboardSubscription>) -> Result<Vec<CarriedOverRow>> {
        let balances = try_join_all(candidates.into_iter().map(|row| async move {
            let carried = self.billing.get_carried_over(&row.subscription_id, row.current_period_start).await?;
            Ok((row, carried))
        }));
        let carrying = balances.await?.into_iter().filter(|(_, carried)| carried.periods > 0.0);
        let to_row = |(row, carried): (DashboardSubscription, CarriedOver)| {
            let price = carried.unit_amount_decimal.value().filter(|price| !price.is_empty());
            CarriedOverRow {
                periods: carried.periods,
                megabyte_months: carried.megabyte_months,
                amount: price.map_or(0.0, |price| amount_for_megabyte_months(carried.charged_megabyte_months, &price)),
                current_period_end: row.current_period_end,
                subscription: row.into(),
            }
        };
        Ok(carrying.map(to_row).collect())
    }

    async fn get_retention(&self, now: JsDate) -> Result<WithTotal<RetentionRow>> {
        let stopped = self.dashboard.get_stopped_subscriptions(now.plus_days(-BILLING_DELETION_DAYS)).await?;
        let user_ids = stopped.iter().filter_map(|row| non_empty(row.user_id.as_ref())).cloned().collect();
        let covered = self.get_covered_user_ids(user_ids, now).await?;
        let mut retained: Vec<RetentionRow> = stopped
            .into_iter()
            .filter(|row| !row.user_id.as_ref().is_some_and(|user_id| covered.contains(user_id)))
            .filter_map(|row| {
                let stopped_at = self.stopped_at(&row)?;
                Some(RetentionRow {
                    subscription: row.into(),
                    stopped_at,
                    kept_until: stopped_at.plus_days(BILLING_RETENTION_DAYS),
                    deleted_by: stopped_at.plus_days(BILLING_DELETION_DAYS),
                    last_notice: None,
                })
            })
            .filter(|row| row.deleted_by > now)
            .collect();
        retained.sort_by_key(|row| row.deleted_by);
        let total = retained.len() as f64;
        retained.truncate(PAGE);

        let user_ids: Vec<String> =
            retained.iter().filter_map(|row| non_empty(row.subscription.user_id.as_ref())).cloned().collect();
        let notices = self.dashboard.get_latest_notices(&user_ids).await?;
        for row in &mut retained {
            let user_id = non_empty(row.subscription.user_id.as_ref());
            row.last_notice = user_id.and_then(|user_id| notices.get(user_id)).copied();
        }
        Ok(WithTotal { total, items: retained })
    }

    async fn get_covered_user_ids(&self, user_ids: Vec<String>, now: JsDate) -> Result<IndexSet<String>> {
        let family_payers = self.dashboard.get_family_payers(&user_ids).await?;
        let payer_ids = unique(user_ids.iter().chain(family_payers.values()).cloned());
        let (grants, payer_subscriptions, holders) = try_join!(
            self.billing.get_current_entitlements(&payer_ids, now, None),
            self.dashboard.get_latest_subscriptions(&payer_ids),
            self.dashboard.get_credit_holder_ids(&payer_ids),
        )?;
        let mut prepaid = IndexSet::new();
        for id in holders {
            let payment_failed = is_payment_failed(payer_subscriptions.get(&id));
            if !payment_failed && self.billing.has_credit_access(&id, Some(now)).await? {
                prepaid.insert(id);
            }
        }
        let is_entitled = |id: &String| {
            prepaid.contains(id) || is_covered(grants.get(id).and_then(|grants| grants.without_subscription.as_ref()))
        };

        let is_user_covered = |user_id: &String| match non_empty(family_payers.get(user_id)) {
            Some(payer_id) => is_backup_allowed(&self.ctx, payer_subscriptions.get(payer_id)) || is_entitled(payer_id),
            None => is_entitled(user_id),
        };
        Ok(user_ids.into_iter().filter(is_user_covered).collect())
    }

    fn stopped_at(&self, row: &DashboardSubscriptionWithInactivity) -> Option<JsDate> {
        if let Some(ended_at) = row.ended_at {
            return Env::new(&self.ctx).billing_starts_at().map(|starts_at| starts_at.max(ended_at));
        }
        let paused_at = || row.payment_failed_at.map(|failed_at| failed_at.plus_days(BILLING_GRACE_PERIOD_DAYS));
        row.inactive_since.or_else(paused_at)
    }
}
