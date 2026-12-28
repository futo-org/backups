use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct DiscordLink {
    pub id: String,
    pub user_id: String,
    pub discord_user_id: String,
    pub discord_username: String,
    pub created_at: JsDate,
    pub tester_role_granted_at: Option<JsDate>,
    pub tester_welcomed_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
