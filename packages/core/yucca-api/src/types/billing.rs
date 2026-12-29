use component::{Maybe, Model, Rest, Row};
use js_compat::{JsDate, JsValue};

use crate::schema::enums::{BillingInactiveReason, BillingProviderName, BillingRoute, BillingStatus};
pub use crate::schema::tables::billing_subscription::BillingSubscription;

macro_rules! subscription_and {
    ($(#[$attribute:meta])* $name:ident { $($field:ident: $kind:ty,)* }) => {
        $(#[$attribute])*
        pub struct $name {
            pub id: String,
            pub billing_customer_id: String,
            pub provider: BillingProviderName,
            pub provider_subscription_id: String,
            pub provider_price_id: String,
            pub route: BillingRoute,
            pub status: BillingStatus,
            pub currency: String,
            pub started_at: JsDate,
            pub current_period_start: JsDate,
            pub current_period_end: JsDate,
            pub cancel_at: Option<JsDate>,
            pub ended_at: Option<JsDate>,
            pub inactive_reason: Option<BillingInactiveReason>,
            pub billing_country: Option<String>,
            pub payment_failed_at: Option<JsDate>,
            pub synced_at: JsDate,
            pub created_at: JsDate,
            $(pub $field: $kind,)*
            #[model(rest)]
            pub rest: Rest,
        }
    };
}

macro_rules! usage_record_and {
    ($(#[$attribute:meta])* $name:ident { $($(#[$option:meta])* $field:ident: $kind:ty,)* }) => {
        $(#[$attribute])*
        pub struct $name {
            pub id: String,
            pub billing_subscription_id: String,
            pub day: String,
            pub user_ids: Vec<String>,
            pub billable_bytes: JsValue,
            pub megabyte_months: f64,
            pub unit_amount_decimal: String,
            pub currency: String,
            pub reported_at: Option<JsDate>,
            pub report_attempts: f64,
            pub last_report_error: Option<String>,
            pub created_at: JsDate,
            pub entitled: bool,
            pub credit_funded: Maybe<JsValue>,
            $($(#[$option])* pub $field: $kind,)*
            #[model(rest)]
            pub rest: Rest,
        }
    };
}

#[derive(Clone, Debug, Model)]
pub struct BillingSubscriptionState {
    pub billing_customer_id: Maybe<String>,
    pub provider: BillingProviderName,
    pub provider_subscription_id: String,
    pub provider_price_id: String,
    pub route: BillingRoute,
    pub status: BillingStatus,
    pub currency: String,
    pub started_at: JsDate,
    pub current_period_start: JsDate,
    pub current_period_end: JsDate,
    pub cancel_at: Maybe<JsDate>,
    pub ended_at: Maybe<JsDate>,
    pub inactive_reason: Maybe<BillingInactiveReason>,
    pub billing_country: Maybe<String>,
    pub payment_failed_at: Maybe<JsDate>,
    pub synced_at: JsDate,
}

subscription_and! {
    #[derive(Clone, Debug, Model, Row)]
    BillingSubscriptionWithCustomer {
        user_id: Option<String>,
        provider_customer_id: String,
    }
}

#[derive(Clone, Debug, Model)]
pub struct SubscriptionStatusChange {
    pub to_status: BillingStatus,
    pub from_status: Option<BillingStatus>,
    pub changed_at: JsDate,
}

subscription_and! {
    #[derive(Clone, Debug, Model, Row)]
    BillingSubscriptionToRecord {
        user_id: Option<String>,
        provider_customer_id: String,
        status_changes: Vec<SubscriptionStatusChange>,
        last_recorded_day: Option<String>,
    }
}

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryReading {
    pub repository_id: String,
    pub connection_id: String,
    pub connection_type: String,
    pub size_bytes: f64,
    pub object_count: f64,
    pub timestamp: JsDate,
}

usage_record_and! {
    #[derive(Clone, Debug, Model)]
    UsageRecord {
        #[model(optional)]
        funded: Option<f64>,
    }
}

usage_record_and! {
    #[derive(Clone, Debug, Model, Row)]
    UnreportedUsage {
        provider_customer_id: String,
        current_period_start: JsDate,
        current_period_end: JsDate,
        cancel_at: Option<JsDate>,
        ended_at: Option<JsDate>,
    }
}

#[derive(Clone, Debug, Model, Row)]
pub struct StatementPeriod {
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub status: String,
    pub total: JsValue,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct CarriedOver {
    pub megabyte_months: f64,
    pub charged_megabyte_months: f64,
    pub periods: f64,
    pub unit_amount_decimal: Maybe<String>,
}

impl CarriedOver {
    pub fn unit_amount_decimal(&self) -> Option<&str> {
        self.unit_amount_decimal.as_ref().value().map(String::as_str)
    }
}

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct UsageEstimate {
    pub megabyte_months: f64,
    pub carried_over_megabyte_months: f64,
    pub carried_over_periods: f64,
    pub carried_over_amount: f64,
    pub charged_megabyte_months: f64,
    pub amount: f64,
}
