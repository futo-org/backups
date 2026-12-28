use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct InviteCodeRedemption {
    pub id: String,
    pub invite_code_id: String,
    pub user_id: Option<String>,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
