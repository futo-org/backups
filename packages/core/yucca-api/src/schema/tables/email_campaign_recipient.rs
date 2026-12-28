use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum EmailCampaignRecipientStatus {
    Pending,
    Sent,
    Failed,
    Suppressed,
}

#[derive(Clone, Debug, Model, Row)]
pub struct EmailCampaignRecipient {
    pub id: String,
    pub campaign_id: String,
    pub user_id: Option<String>,
    pub email: String,
    pub name: String,
    pub invite_code: Option<String>,
    pub status: EmailCampaignRecipientStatus,
    pub error: Option<String>,
    pub batch_key: Option<String>,
    pub provider_message_id: Option<String>,
    pub sent_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
