use std::collections::HashSet;

use backups_shared::connections::connection_type_flag;
use component::{Error, Maybe, Model, Rest, Result, SyncCallback, ToJs, component};
use js_compat::{JsDate, JsObject, JsValue, to_number};

use crate::repositories::connection::{
    Connection, ConnectionRepository, ConnectionUpdate, ConnectionWithCounts, NewAuditEntry, NewConnection,
};
use crate::repositories::repository::{Repository, RepositoryRepository};
use crate::services::api::session::AuthDto;

const FOREIGN_KEY_VIOLATION: &str = "23503";
const DELETE_REPOSITORY: &str = "repository.delete";

#[derive(Clone, Debug, Model)]
pub struct ConnectionDto {
    pub id: String,
    #[model(optional)]
    pub user_id: Option<String>,
    #[model(rename = "type")]
    pub kind: String,
    pub name: String,
    pub created_at: JsDate,
    pub last_seen_at: Option<JsDate>,
    #[model(optional)]
    pub client_name: Option<String>,
    pub repository_count: f64,
    pub session_count: f64,
    pub size_bytes: f64,
    pub object_count: f64,
    pub billable_bytes: f64,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionListResponse {
    pub connections: Vec<ConnectionDto>,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionResponse {
    pub connection: ConnectionDto,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionCreateRequest {
    #[model(rename = "type")]
    pub kind: String,
    pub name: String,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionUpdateRequest {
    pub name: Maybe<String>,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionAdoptRequest {
    pub repository_ids: Vec<String>,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionTicket {
    pub id: String,
    pub user_id: String,
    pub valid_at: Option<JsDate>,
}

fn count(value: &JsValue) -> f64 {
    match value {
        JsValue::Undefined | JsValue::Null => 0.0,
        JsValue::Number(value) => *value,
        JsValue::String(text) => to_number(text),
        _ => f64::NAN,
    }
}

impl From<ConnectionWithCounts> for ConnectionDto {
    fn from(row: ConnectionWithCounts) -> Self {
        Self {
            repository_count: count(&row.repository_count),
            session_count: count(&row.session_count),
            size_bytes: count(&row.size_bytes),
            object_count: count(&row.object_count),
            billable_bytes: count(&row.billable_bytes),
            id: row.id,
            user_id: None,
            kind: row.kind,
            name: row.name,
            created_at: row.created_at,
            last_seen_at: row.last_seen_at,
            client_name: None,
            rest: row.rest,
        }
    }
}

impl From<Connection> for ConnectionDto {
    fn from(row: Connection) -> Self {
        Self {
            id: row.id,
            user_id: Some(row.user_id),
            kind: row.kind,
            name: row.name,
            created_at: row.created_at,
            last_seen_at: row.last_seen_at,
            client_name: Some(row.client_name),
            repository_count: 0.0,
            session_count: 0.0,
            size_bytes: 0.0,
            object_count: 0.0,
            billable_bytes: 0.0,
            rest: row.rest,
        }
    }
}

fn owns_repositories() -> Error {
    Error::bad_request("Connection still owns repositories; adopt or delete them first")
        .with_class("ConnectionOwnsRepositoriesException")
}

fn holds_write_once_repositories() -> Error {
    Error::bad_request("Connection holds write-only repositories; disable write-only on them first")
        .with_class("ConnectionHasWriteOnceRepositoriesException")
}

fn feature_not_enabled(feature: &str) -> Error {
    Error::forbidden(format!("Feature '{feature}' is not enabled for this account"))
        .with_class("FeatureNotEnabledException")
}

fn is_enabled(features: &JsObject, flag: &str) -> bool {
    features.get(flag).and_then(JsValue::as_bool).unwrap_or(false)
}

fn audit_deletion(ticket: &ConnectionTicket, repositories: Vec<Repository>) -> Result<Vec<NewAuditEntry>> {
    if repositories.iter().any(|repository| repository.worm) {
        return Err(holds_write_once_repositories());
    }
    let entry = |repository: Repository| NewAuditEntry {
        action: DELETE_REPOSITORY.into(),
        user_id: Some(ticket.user_id.clone()),
        detail: JsObject::new()
            .with("ticket", JsObject::new().with("id", ticket.id.as_str()).with("validAt", ticket.valid_at))
            .with("repository", repository.into_js())
            .into(),
    };
    Ok(repositories.into_iter().map(entry).collect())
}

#[component]
pub struct ConnectionService {
    connections: ConnectionRepository,
    repositories: RepositoryRepository,
}

#[component]
impl ConnectionService {
    pub fn new(connections: ConnectionRepository, repositories: RepositoryRepository) -> Self {
        Self { connections, repositories }
    }

    pub async fn list(&self, auth: &AuthDto) -> Result<ConnectionListResponse> {
        let rows = self.connections.get_by_user_with_repository_counts(&auth.id).await?;
        Ok(ConnectionListResponse { connections: rows.into_iter().map(ConnectionDto::from).collect() })
    }

    async fn get_owned(&self, auth: &AuthDto, id: &str) -> Result<Connection> {
        match self.connections.get_by_id(id).await? {
            None => Err(Error::not_found(format!("No connection with id {id}"))),
            Some(connection) if connection.user_id != auth.id => Err(Error::unauthorized()),
            Some(connection) => Ok(connection),
        }
    }

    pub async fn create(&self, auth: &AuthDto, dto: &ConnectionCreateRequest) -> Result<ConnectionResponse> {
        if let Some(flag) = connection_type_flag(&dto.kind)
            && !is_enabled(&auth.features, flag)
        {
            return Err(feature_not_enabled(flag));
        }
        let ConnectionCreateRequest { kind, name } = dto.clone();
        let connection = self.connections.create(NewConnection { user_id: auth.id.clone(), kind, name }).await?;
        Ok(ConnectionResponse { connection: connection.into() })
    }

    pub async fn update(&self, auth: &AuthDto, id: &str, dto: &ConnectionUpdateRequest) -> Result<Connection> {
        self.get_owned(auth, id).await?;
        let name = match &dto.name {
            Maybe::Absent => Maybe::Undefined,
            name => name.clone(),
        };
        self.connections.update(id, ConnectionUpdate { name }).await
    }

    pub async fn delete(&self, auth: &AuthDto, id: &str, force: bool) -> Result<()> {
        self.get_owned(auth, id).await?;

        let connection = self.list(auth).await?.connections.into_iter().find(|row| row.id == id);
        if let Some(connection) = connection {
            if connection.repository_count > 0.0 {
                return Err(owns_repositories());
            }
            if !force && connection.session_count > 0.0 && auth.connection_id.as_deref() != Some(id) {
                return Err(Error::conflict("Connection is in use by a signed-in device; sign it out first"));
            }
        }

        self.connections.delete(id).await.map_err(|error| match error.code() {
            Some(FOREIGN_KEY_VIOLATION) => owns_repositories(),
            _ => error,
        })
    }

    pub async fn delete_with_repositories(&self, ticket: &ConnectionTicket, id: &str) -> Result<()> {
        let connection = self.connections.get_by_id(id).await?;
        if connection.is_none_or(|connection| connection.user_id != ticket.user_id) {
            return Err(Error::not_found(format!("No connection with id {id}")));
        }
        let ticket = ticket.clone();
        let audit = SyncCallback::new(move |(repositories,)| audit_deletion(&ticket, repositories));
        self.connections.delete_with_repositories(id, audit).await
    }

    pub async fn adopt(&self, auth: &AuthDto, id: &str, dto: &ConnectionAdoptRequest) -> Result<()> {
        let target = self.get_owned(auth, id).await?;
        let default_connection = self.connections.get_or_create_default(&auth.id).await?;
        let owned = self.connections.get_by_user(&auth.id).await?;
        let same_type = owned.into_iter().filter(|connection| connection.kind == target.kind);
        let adoptable_from: HashSet<String> =
            std::iter::once(default_connection.id).chain(same_type.map(|connection| connection.id)).collect();

        let repositories = self.repositories.get_by_ids(&dto.repository_ids).await?;
        if repositories.len() != dto.repository_ids.len() {
            return Err(Error::not_found("One or more repositories do not exist"));
        }
        for repository in repositories {
            if repository.user_id != auth.id {
                return Err(Error::unauthorized());
            }
            if repository.connection_id != target.id && !adoptable_from.contains(&repository.connection_id) {
                return Err(Error::bad_request(format!(
                    "Repository {} belongs to a connection of another type; only repositories on the default \
                     connection or on a {} connection can be adopted",
                    repository.id, target.kind
                )));
            }
        }

        self.repositories.reparent(&dto.repository_ids, &target.id).await
    }
}
