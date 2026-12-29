use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct StorageOfferClaim {
    pub id: String,
    pub entitlement_id: Option<String>,
    pub offer_id: String,
    pub user_id: Option<String>,
    pub discord_user_id: String,
    pub claimed_at: JsDate,
    pub email_due_at: Option<JsDate>,
    pub email_attempts: f64,
    pub email_template: Option<String>,
    pub credit_id: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}
