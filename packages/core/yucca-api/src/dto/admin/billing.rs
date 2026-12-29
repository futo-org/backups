use component::{Model, Row};
use js_compat::JsDate;

use crate::schema::enums::{BillingProviderName, BillingRoute, BillingStatus};

#[derive(Clone, Debug, Model)]
pub struct UserBillingSubscription {
    pub status: BillingStatus,
    pub route: BillingRoute,
    pub current_period_end: JsDate,
    pub cancel_at: Option<JsDate>,
    pub ended_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserBillingUsage {
    pub day: JsDate,
    pub megabyte_months: f64,
    pub reported_at: Option<JsDate>,
    pub report_attempts: f64,
    pub last_report_error: Option<String>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserBillingStatement {
    pub provider_invoice_id: String,
    pub status: String,
    pub total: f64,
    pub currency: String,
    pub period_end: JsDate,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserBillingStatusChange {
    pub id: String,
    pub to_status: BillingStatus,
    pub reason: String,
    pub changed_at: JsDate,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserBillingProviderEvent {
    pub provider_event_id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub occurred_at: JsDate,
}

#[derive(Clone, Debug, Model)]
pub struct UserBilling {
    pub provider: BillingProviderName,
    pub provider_customer_id: String,
    pub subscription: Option<UserBillingSubscription>,
    pub usage: Vec<UserBillingUsage>,
    pub statements: Vec<UserBillingStatement>,
    pub status_changes: Vec<UserBillingStatusChange>,
    pub provider_events: Vec<UserBillingProviderEvent>,
}

#[derive(Clone, Debug, Model)]
pub struct UserBillingResponse {
    pub billing: Option<UserBilling>,
}
