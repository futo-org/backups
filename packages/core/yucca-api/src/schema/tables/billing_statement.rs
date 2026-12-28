use component::{Model, Rest, Row};
use js_compat::{JsDate, JsValue};

use crate::schema::enums::BillingProviderName;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingStatement {
    pub id: String,
    pub billing_subscription_id: String,
    pub provider: BillingProviderName,
    pub provider_invoice_id: String,
    pub status: String,
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub megabyte_months: JsValue,
    pub subtotal: JsValue,
    pub tax: JsValue,
    pub total: JsValue,
    pub currency: String,
    pub document_url: Option<String>,
    pub synced_at: JsDate,
    pub created_at: JsDate,
    pub paid_at: Option<JsDate>,
    pub paid_at_checked_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
