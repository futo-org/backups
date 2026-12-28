use component::{Model, Rest};
use js_compat::JsDate;

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub enum SessionKind {
    Web,
    Device,
}

#[derive(Clone, Debug, Model)]
pub struct UserSessionConnection {
    pub id: String,
    pub name: String,
    #[model(rename = "type")]
    pub kind: String,
}

#[derive(Clone, Debug, Model)]
pub struct UserSession {
    pub id: String,
    pub created_at: Option<JsDate>,
    pub last_seen_at: Option<JsDate>,
    pub last_seen_ip: Option<String>,
    pub user_agent: Option<String>,
    pub kind: Option<SessionKind>,
    pub current: bool,
    pub connection: Option<UserSessionConnection>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct UserSessionListResponse {
    pub sessions: Vec<UserSession>,
}

#[derive(Clone, Debug, Model)]
pub struct UserSessionRevokeOthersResponse {
    pub revoked: f64,
}
