use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::{BillingProviderName, BillingRoute};

#[derive(Clone, Debug, Model, Row)]
pub struct BillingCheckout {
    pub id: String,
    pub billing_customer_id: String,
    pub provider: BillingProviderName,
    pub provider_checkout_id: String,
    pub route: BillingRoute,
    pub expires_at: JsDate,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
