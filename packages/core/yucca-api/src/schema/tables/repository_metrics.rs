use component::{Model, Rest, Row};
use js_compat::{JsDate, JsValue};

use crate::schema::enums::BackupStatus;

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryMetrics {
    pub id: String,
    pub size_bytes: JsValue,
    pub last_backup: Option<JsDate>,
    pub last_backup_duration: Option<f64>,
    pub last_started: Option<JsDate>,
    pub last_backup_status: Option<BackupStatus>,
    pub last_successful_backup: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
