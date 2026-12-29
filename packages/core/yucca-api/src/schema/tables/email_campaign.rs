use component::{Model, Rest, Row};
use js_compat::{JsDate, JsObject};

pub use crate::dto::email::{
    EmailAudience as EmailCampaignAudience, EmailCampaignStage, EmailCategory as EmailCampaignCategory,
};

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
