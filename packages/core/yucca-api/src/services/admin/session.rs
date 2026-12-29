use component::{Model, Result, component};

use crate::repositories::session::{SessionOwner, SessionRepository};

#[derive(Clone, Debug, Model)]
pub struct SessionListResponse {
    pub items: Vec<SessionOwner>,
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

    pub async fn list_for_user(&self, user_id: &str) -> Result<SessionListResponse> {
        Ok(SessionListResponse { items: self.sessions.get_by_user(user_id).await? })
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        self.sessions.delete(id).await
    }

    pub async fn delete_for_user(&self, user_id: &str) -> Result<()> {
        self.sessions.delete_by_user(user_id).await
    }
}
