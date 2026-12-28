use component::{Model, Rest, Row};
use js_compat::{JsDate, JsValue};

use crate::schema::enums::BackupStatus;

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryMetricsHistory {
    pub id: String,
    pub repository_id: String,
    pub created_at: JsDate,
    pub size_bytes: JsValue,
    pub started: Option<JsDate>,
    pub backup: Option<JsDate>,
    pub backup_duration: Option<f64>,
    pub backup_status: Option<BackupStatus>,
    #[model(rest)]
    pub rest: Rest,
}
