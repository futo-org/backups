use component::{Error, Result, component};

use crate::dto::api::auth::AuthDto;
use crate::dto::api::session::{
    SessionKind, UserSession, UserSessionConnection, UserSessionListResponse, UserSessionRevokeOthersResponse,
};
use crate::repositories::session::{SessionActivity, SessionRepository};
use crate::utils::api_token::require_session;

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
