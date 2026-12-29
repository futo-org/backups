use component::{Maybe, Model};
use http_server::schema::{Schema, Zod, single_line_text};
use js_compat::JsDate;

use crate::schema::enums::BackupStatus;

fn name() -> Schema {
    single_line_text().max(255)
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryDto {
    pub id: String,
    pub worm: bool,
    pub name: String,
    #[zod(.describe("Stable internal site code the repository lives in"))]
    pub site_code: Option<String>,
    #[zod(.describe("Stable, globally unique internal storage cluster code"))]
    pub storage_cluster_code: Option<String>,
    pub connection_id: String,
    pub connection_type: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryMetricsDto {
    pub size_bytes: f64,
    pub last_started: Maybe<JsDate>,
    pub last_backup: Maybe<JsDate>,
    #[zod(BackupStatus::schema().exclude(&["skipped"]).id("RepositoryBackupStatus").nullable().optional())]
    pub last_backup_status: Maybe<BackupStatus>,
    pub last_backup_duration: Maybe<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryMeterDto {
    pub size_bytes: f64,
    pub object_count: f64,
    pub last_updated: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "RepositoryScheduleStatusDto")]
pub struct RepositoryScheduleStatus {
    pub paused: bool,
    #[zod(.describe("When a successful backup was due by, while none has finished since."))]
    pub overdue_since: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryWithMetricsDto {
    pub id: String,
    pub worm: bool,
    pub name: String,
    #[zod(.describe("Stable internal site code the repository lives in"))]
    pub site_code: Option<String>,
    #[zod(.describe("Stable, globally unique internal storage cluster code"))]
    pub storage_cluster_code: Option<String>,
    pub connection_id: String,
    pub connection_type: String,
    pub metrics: RepositoryMetricsDto,
    #[model(optional)]
    pub meter: Option<RepositoryMeterDto>,
    #[zod(.describe("Null until the client reports its backup schedule."))]
    pub schedule: Option<RepositoryScheduleStatus>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryCreateRequestDto {
    #[zod(name())]
    pub name: String,
    pub worm: bool,
    #[model(optional)]
    #[zod(.describe("Internal site code from /meta; defaults to default_site"))]
    pub site: Option<String>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct RepositoryUpdateRequestDto {
    #[model(optional)]
    #[zod(name().optional())]
    pub name: Option<String>,
    #[model(optional)]
    pub worm: Option<bool>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryCreateResponseDto {
    pub repository: RepositoryWithMetricsDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryGetResponseDto {
    pub repository: RepositoryWithMetricsDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryListResponseDto {
    pub repositories: Vec<RepositoryWithMetricsDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryUpdateResponseDto {
    pub repository: RepositoryWithMetricsDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryCreateResticUrlDto {
    pub url: String,
}
