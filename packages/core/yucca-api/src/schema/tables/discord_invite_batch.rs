use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct DiscordInviteBatch {
    pub id: String,
    pub guild_id: String,
    pub channel_id: String,
    pub message_id: Option<String>,
    pub max_claims: f64,
    pub created_by_discord_user_id: String,
    pub created_at: JsDate,
    pub cancelled_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
