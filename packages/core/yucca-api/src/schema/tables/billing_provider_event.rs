use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::BillingProviderName;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingProviderEvent {
    pub provider: BillingProviderName,
    pub provider_event_id: String,
    pub billing_subscription_id: Option<String>,
    #[model(rename = "type")]
    pub kind: String,
    pub occurred_at: JsDate,
    pub received_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
