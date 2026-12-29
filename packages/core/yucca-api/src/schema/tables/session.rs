use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct Session {
    pub id: String,
    pub user_id: String,
    pub access_token: String,
    pub connection_id: Option<String>,
    pub kind: Option<String>,
    pub created_at: Option<JsDate>,
    pub last_seen_at: Option<JsDate>,
    pub last_seen_ip: Option<String>,
    pub user_agent: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}
