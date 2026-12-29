use backups_shared::constants::MS_PER_DAY;
use component::{Ctx, Model, js_function};
use js_compat::{JsDate, numbers, to_number};

use crate::constants::{BILLING_REMINDER_DAYS, MB};
use crate::env::Env;
use crate::repositories::billing_subscription::CustomerStatement;
use crate::schema::enums::{BillingInactiveReason, BillingRoute, BillingStatus};
use crate::types::billing::{BillingSubscription, UnreportedUsage};
use crate::utils::usage_math::{
    DayUsage, amount_for_megabyte_months, charged_megabyte_months, price_per_megabyte_month,
};

#[derive(Clone, Copy, Debug, Model)]
pub struct SubscriptionPeriod {
    pub current_period_start: JsDate,
    pub cancel_at: Option<JsDate>,
    pub ended_at: Option<JsDate>,
}

impl From<&BillingSubscription> for SubscriptionPeriod {
    fn from(subscription: &BillingSubscription) -> Self {
        let BillingSubscription { current_period_start, cancel_at, ended_at, .. } = *subscription;
        Self { current_period_start, cancel_at, ended_at }
    }
}

impl From<&CustomerStatement> for SubscriptionPeriod {
    fn from(statement: &CustomerStatement) -> Self {
        let CustomerStatement { current_period_start, cancel_at, ended_at, .. } = *statement;
        Self { current_period_start, cancel_at, ended_at }
    }
}

impl From<&UnreportedUsage> for SubscriptionPeriod {
    fn from(usage: &UnreportedUsage) -> Self {
        let UnreportedUsage { current_period_start, cancel_at, ended_at, .. } = *usage;
        Self { current_period_start, cancel_at, ended_at }
    }
}

#[js_function]
#[js(null)]
pub fn route_for_country(ctx: &Ctx, country: &str) -> Option<BillingRoute> {
    let env = Env::new(ctx);
    let includes = |countries: Vec<String>| countries.iter().any(|code| code == country);
    if includes(env.billing_self_managed_countries()) {
        Some(BillingRoute::SelfManaged)
    } else if includes(env.billing_refused_countries()) {
        None
    } else {
        Some(BillingRoute::ProviderMerchant)
    }
}

#[js_function]
pub fn is_open(subscription: Option<&BillingSubscription>) -> bool {
    subscription.is_some_and(|subscription| subscription.ended_at.is_none())
}

#[js_function]
pub fn is_ending_period(period_start: JsDate, subscription: SubscriptionPeriod) -> bool {
    period_start == subscription.current_period_start
        && (subscription.cancel_at.is_some() || subscription.ended_at.is_some())
}

#[js_function]
pub fn is_charge_due(ctx: &Ctx, amount: f64, carried_periods: f64) -> bool {
    let env = Env::new(ctx);
    amount >= env.billing_minimum_charge() || carried_periods >= env.billing_max_carried_periods()
}

#[js_function]
pub fn is_payment_failed(subscription: Option<&BillingSubscription>) -> bool {
    subscription.is_some_and(|subscription| {
        subscription.status == BillingStatus::Inactive
            && subscription.inactive_reason == Some(BillingInactiveReason::PaymentFailed)
    })
}

#[js_function]
pub fn is_billing_required(ctx: &Ctx, now: Option<JsDate>) -> bool {
    let now = now.unwrap_or_else(|| ctx.now());
    Env::new(ctx).billing_starts_at().is_some_and(|starts_at| starts_at <= now)
}

#[js_function]
pub fn estimate_monthly_cost(ctx: &Ctx, billable_bytes: f64, per_terabyte_month: &str) -> f64 {
    let env = Env::new(ctx);
    let unit_amount_decimal = price_per_megabyte_month(to_number(per_terabyte_month));
    let usage = DayUsage { megabyte_months: numbers::round(billable_bytes / MB), entitled: None };
    let megabyte_months = charged_megabyte_months(
        &[usage],
        env.billing_minimum_megabyte_months(),
        env.billing_minimum_megabyte_months_charge(),
        Some(&unit_amount_decimal),
    );
    amount_for_megabyte_months(megabyte_months, &unit_amount_decimal)
}

#[js_function]
pub fn has_active_subscription(subscription: Option<&BillingSubscription>) -> bool {
    is_open(subscription) && subscription.is_some_and(|subscription| subscription.status == BillingStatus::Active)
}

#[js_function]
pub fn is_backup_allowed(ctx: &Ctx, subscription: Option<&BillingSubscription>) -> bool {
    !is_payment_failed(subscription) && (!is_billing_required(ctx, None) || has_active_subscription(subscription))
}

#[js_function]
pub fn due_billing_reminder(starts_at: JsDate, noticed_at: JsDate, now: JsDate) -> Option<i64> {
    if now >= starts_at {
        return None;
    }
    BILLING_REMINDER_DAYS.into_iter().rev().find(|days| {
        let opens_at = JsDate(starts_at.millis() - days * MS_PER_DAY);
        opens_at <= now && opens_at > noticed_at
    })
}
