use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingAccountMember {
    pub user_id: String,
    pub billing_account_id: String,
    pub joined_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
