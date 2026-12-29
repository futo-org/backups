use component::{Maybe, Model};
use http_server::schema::{Schema, Zod, boolean, int, object, record, string, unknown};
use js_compat::{JsDate, JsObject, JsValue};

use crate::schema::enums::BackupStatus;

fn defined<'a>(value: &'a JsValue, key: &str) -> Option<&'a JsValue> {
    value.get(key).filter(|field| !field.is_undefined())
}

fn has_outcome(request: &JsValue) -> bool {
    defined(request, "status").or(defined(request, "success")).is_some()
}

fn resolve_outcome(request: JsValue) -> JsValue {
    let fallback = match defined(&request, "success").and_then(JsValue::as_bool) {
        Some(true) => BackupStatus::Complete,
        _ => BackupStatus::Failed,
    };
    let status = defined(&request, "status").cloned().unwrap_or_else(|| fallback.as_str().into());
    let duration = request.get("durationMs").cloned().unwrap_or_default();
    JsObject::new().with("status", status).with("durationMs", duration).into()
}

fn backup_end_schema() -> Schema {
    object([
        ("status", BackupStatus::schema().optional()),
        ("success", boolean().optional()),
        ("durationMs", int().min(0)),
    ])
    .refine(has_outcome)
    .error("Either status or success is required")
    .error_path(["status"])
    .transform(resolve_outcome)
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(schema = backup_end_schema())]
pub struct SubmitBackupEndRequestDto {
    pub status: BackupStatus,
    pub duration_ms: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SubmitUpdateSizeRequestDto {
    #[zod(int().min(0))]
    pub size_bytes: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryMetricsHistoryDto {
    pub id: String,
    pub repository_id: String,
    pub created_at: JsDate,
    pub size_bytes: Maybe<f64>,
    pub started: Maybe<JsDate>,
    pub backup: Maybe<JsDate>,
    pub backup_status: Maybe<BackupStatus>,
    pub backup_duration: Maybe<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryMetricsHistoryListResponseDto {
    pub items: Vec<RepositoryMetricsHistoryDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SubmitStructuredLogRequestDto {
    pub summary: String,
    #[zod(record(string(), unknown()))]
    pub data: JsObject,
}
