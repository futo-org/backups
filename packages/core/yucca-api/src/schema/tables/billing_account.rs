use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingAccount {
    pub id: String,
    pub owner_id: String,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
