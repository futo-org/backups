use backups_shared::connections::CONNECTION_TYPES;
use component::Model;
use http_server::schema::{Schema, Zod, enumeration, single_line_text, uuid};
use js_compat::{JsDate, JsObject};

use crate::dto::pagination::{SortOrder, cursor_schema, limit_schema};
use crate::schema::enums::BackupStatus;

fn statuses_or_none() -> Schema {
    enumeration(BackupStatus::VALUES.iter().map(BackupStatus::as_str).chain(["none"]))
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryOwnerDto {
    pub id: String,
    pub name: String,
    pub email: String,
    pub disabled: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryMetricsDto {
    pub size_bytes: f64,
    pub last_started: Option<JsDate>,
    pub last_backup: Option<JsDate>,
    pub last_backup_status: Option<BackupStatus>,
    pub last_backup_duration: Option<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryAdminDto {
    pub id: String,
    pub name: String,
    pub worm: bool,
    #[zod(.describe("Stable internal site code"))]
    pub site_code: String,
    #[zod(.describe("Stable, globally unique internal storage cluster code"))]
    pub storage_cluster_code: String,
    pub connection_id: String,
    pub connection_type: String,
    pub user: RepositoryOwnerDto,
    pub metrics: RepositoryMetricsDto,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct RepositoryListQueryDto {
    #[model(optional)]
    #[zod(cursor_schema())]
    pub cursor: Option<String>,
    #[model(optional)]
    #[zod(limit_schema())]
    pub limit: Option<String>,
    #[model(optional)]
    #[zod(uuid().optional())]
    pub user_id: Option<String>,
    #[model(optional)]
    #[zod(single_line_text()
        .max(200)
        .optional()
        .describe("Matches the repository name or owner email (substring)"))]
    pub q: Option<String>,
    #[model(optional)]
    #[zod(enumeration(CONNECTION_TYPES).optional())]
    pub connection_type: Option<String>,
    #[model(optional)]
    #[zod(single_line_text().max(100).optional())]
    pub site_code: Option<String>,
    #[model(optional)]
    #[zod(enumeration(["true", "false"]).optional())]
    pub worm: Option<String>,
    #[model(optional)]
    #[zod(statuses_or_none()
        .optional()
        .describe("Last backup status; 'none' matches repositories that never reported a backup"))]
    pub status: Option<String>,
    #[model(optional)]
    #[zod(enumeration(["name", "size", "lastBackup"])
        .optional()
        .meta(JsObject::new().with("id", "RepositorySortField").with("default", "name")))]
    pub sort: Option<String>,
    #[model(optional)]
    #[zod(.meta(JsObject::new().with("default", "asc")))]
    pub order: Option<SortOrder>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryListResponseDto {
    pub items: Vec<RepositoryAdminDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryGetResponseDto {
    pub repository: RepositoryAdminDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryCreateRequestDto {
    #[zod(single_line_text().max(255))]
    pub name: String,
    #[model(optional)]
    #[zod(uuid().optional().describe("Owner; defaults to the admin service user"))]
    pub user_id: Option<String>,
    #[model(optional)]
    pub worm: Option<bool>,
    #[model(optional)]
    #[zod(.describe("Internal site code to place the repository in; defaults to the topology default site"))]
    pub site: Option<String>,
    #[model(optional)]
    #[zod(enumeration(CONNECTION_TYPES)
        .optional()
        .describe("Connection type for the owning connection; defaults to 'restic' (manual use)"))]
    pub connection_type: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryCreateResponseDto {
    pub repository: RepositoryAdminDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryUrlResponseDto {
    pub url: String,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct RepositoryUpdateRequestDto {
    #[model(optional)]
    #[zod(single_line_text().max(255).optional())]
    pub name: Option<String>,
    #[model(optional)]
    pub worm: Option<bool>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryUpdateResponseDto {
    pub repository: RepositoryAdminDto,
}
