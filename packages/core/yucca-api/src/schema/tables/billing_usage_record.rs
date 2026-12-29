use component::{Maybe, Model, Rest, Row};
use js_compat::{JsDate, JsValue};

#[derive(Clone, Debug, Model, Row)]
pub struct BillingUsageRecord {
    pub id: String,
    pub billing_subscription_id: String,
    pub day: JsDate,
    pub user_ids: Vec<String>,
    pub billable_bytes: JsValue,
    pub megabyte_months: JsValue,
    pub unit_amount_decimal: String,
    pub currency: String,
    pub reported_at: Option<JsDate>,
    pub report_attempts: f64,
    pub last_report_error: Option<String>,
    pub created_at: JsDate,
    pub entitled: bool,
    pub credit_funded: Maybe<JsValue>,
    #[model(rest)]
    pub rest: Rest,
}
