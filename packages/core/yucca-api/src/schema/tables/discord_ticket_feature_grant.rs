use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct DiscordTicketFeatureGrant {
    pub id: String,
    pub thread_id: String,
    pub user_id: String,
    pub flag: String,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
