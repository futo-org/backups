use component::{Error, Model, Rest, Result, component};
use js_compat::{JsDate, JsObject};

use crate::repositories::session::{SessionActivity, SessionRepository};

#[derive(Clone, Debug, Model)]
pub struct AuthDto {
    pub id: String,
    pub name: String,
    pub email: String,
    pub session_id: Option<String>,
    pub api_token_id: Option<String>,
    pub scopes: Option<Vec<String>>,
    pub connection_id: Option<String>,
    pub features: JsObject,
    #[model(rest)]
    pub rest: Rest,
}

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

pub fn require_session(auth: &AuthDto) -> Result<&str> {
    match auth.session_id.as_deref() {
        Some(session_id) if !session_id.is_empty() => Ok(session_id),
        _ => Err(Error::forbidden("Sign in to do this; an API token cannot")),
    }
}

fn describe(row: SessionActivity, current: Option<&str>) -> UserSession {
    let connection = match (row.connection_id, row.connection_name, row.connection_type) {
        (Some(id), Some(name), Some(kind)) if ![&id, &name, &kind].iter().any(|text| text.is_empty()) => {
            Some(UserSessionConnection { id, name, kind })
        }
        _ => None,
    };
    UserSession {
        current: Some(row.id.as_str()) == current,
        id: row.id,
        created_at: row.created_at,
        last_seen_at: row.last_seen_at,
        last_seen_ip: row.last_seen_ip,
        user_agent: row.user_agent,
        kind: row.kind.as_deref().and_then(SessionKind::parse),
        connection,
        rest: row.rest.without(&["kind"]),
    }
}

#[component]
pub struct SessionService {
    sessions: SessionRepository,
}

#[component]
impl SessionService {
    pub fn new(sessions: SessionRepository) -> Self {
        Self { sessions }
    }

    pub async fn list(&self, auth: &AuthDto) -> Result<UserSessionListResponse> {
        let rows = self.sessions.get_activity_by_user(&auth.id).await?;
        let current = auth.session_id.as_deref();
        Ok(UserSessionListResponse { sessions: rows.into_iter().map(|row| describe(row, current)).collect() })
    }

    pub async fn revoke(&self, auth: &AuthDto, id: &str) -> Result<()> {
        if auth.session_id.as_deref() == Some(id) {
            return Err(Error::bad_request("Use logout to end the current session"));
        }
        if !self.sessions.delete_owned(&auth.id, id).await? {
            return Err(Error::not_found(format!("No session with id {id}")));
        }
        Ok(())
    }

    pub async fn revoke_other_web_sessions(&self, auth: &AuthDto) -> Result<UserSessionRevokeOthersResponse> {
        let revoked = self.sessions.delete_other_web_sessions(&auth.id, require_session(auth)?).await?;
        Ok(UserSessionRevokeOthersResponse { revoked })
    }
}
