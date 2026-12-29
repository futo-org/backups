use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::BillingStatus;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingStatusChange {
    pub id: String,
    pub billing_subscription_id: String,
    pub from_status: Option<BillingStatus>,
    pub to_status: BillingStatus,
    pub reason: String,
    pub changed_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
