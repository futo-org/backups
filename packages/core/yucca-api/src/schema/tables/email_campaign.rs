use component::{Model, Rest, Row};
use js_compat::{JsDate, JsObject};

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum EmailCampaignCategory {
    Transactional,
    Marketing,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum EmailCampaignStage {
    Draft,
    Scheduled,
    Dispatched,
}

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct EmailCampaignAudience {
    pub all_users: bool,
    pub include_disabled: bool,
    pub user_ids: Vec<String>,
    pub emails: Vec<String>,
    pub feature_flags: Vec<String>,
    pub connection_types: Vec<String>,
    pub allowlist_pending: bool,
}

#[derive(Clone, Debug, Model, Row)]
pub struct EmailCampaign {
    pub id: String,
    pub stage: EmailCampaignStage,
    pub category: Option<EmailCampaignCategory>,
    pub subject: String,
    pub markdown: String,
    pub preview: Option<String>,
    pub audience: JsObject,
    pub created_by: String,
    pub recipient_count: f64,
    pub created_at: JsDate,
    pub scheduled_at: Option<JsDate>,
    pub started_at: Option<JsDate>,
    pub updated_at: JsDate,
    pub revision: f64,
    pub completed_at: Option<JsDate>,
    pub lease_owner: Option<String>,
    pub lease_expires_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
