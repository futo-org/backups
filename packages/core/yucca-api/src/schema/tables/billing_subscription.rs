use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::{BillingInactiveReason, BillingProviderName, BillingRoute, BillingStatus};

#[derive(Clone, Debug, Model, Row)]
pub struct BillingSubscription {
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
    #[model(rest)]
    pub rest: Rest,
}
