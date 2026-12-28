use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct DiscordLinkRequest {
    pub id: String,
    pub code: String,
    pub discord_user_id: String,
    pub discord_username: String,
    pub expires_at: JsDate,
    pub created_at: JsDate,
    pub allowlist_id: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}
