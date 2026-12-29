use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingAccountMemberHistory {
    pub id: String,
    pub user_id: String,
    pub owner_id: String,
    pub joined_at: JsDate,
    pub left_at: Option<JsDate>,
    pub wait_lifted_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
