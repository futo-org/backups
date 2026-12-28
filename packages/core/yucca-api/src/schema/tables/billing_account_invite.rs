use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingAccountInvite {
    pub id: String,
    pub billing_account_id: String,
    pub email: String,
    pub token_hash: String,
    pub created_at: JsDate,
    pub expires_at: JsDate,
    pub email_sent_at: Option<JsDate>,
    pub accepted_at: Option<JsDate>,
    pub accepted_by_user_id: Option<String>,
    pub revoked_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
