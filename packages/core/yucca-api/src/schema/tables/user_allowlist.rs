use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct UserAllowlist {
    pub id: String,
    pub email: Option<String>,
    pub invite_code: String,
    pub invited: bool,
    pub invite_used: bool,
    pub invite_used_at: Option<JsDate>,
    pub created_at: JsDate,
    pub invite_email_sent_at: Option<JsDate>,
    pub discord_user_id: Option<String>,
    pub batch_id: Option<String>,
    pub discord_username: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}
