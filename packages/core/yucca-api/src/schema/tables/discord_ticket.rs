use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct DiscordTicket {
    pub id: String,
    pub thread_id: String,
    pub staff_thread_id: Option<String>,
    pub freshdesk_ticket_id: String,
    pub discord_user_id: String,
    pub user_id: Option<String>,
    pub email_subscribed: bool,
    pub last_mirrored_message_id: Option<String>,
    pub last_staff_mirrored_message_id: Option<String>,
    pub last_freshdesk_conversation_id: Option<String>,
    pub closed_at: Option<JsDate>,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
