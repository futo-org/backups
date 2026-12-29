use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingEntitlement {
    pub id: String,
    pub user_id: Option<String>,
    pub domain: Option<String>,
    pub ends_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub revoked_by: Option<String>,
    pub reason: String,
    pub created_by: String,
    pub created_at: JsDate,
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    #[model(rest)]
    pub rest: Rest,
}
