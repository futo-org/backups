use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::BackupNotificationFrequency;

#[derive(Clone, Debug, Model, Row)]
pub struct ConnectionBackupNotificationPreferences {
    pub connection_id: String,
    pub on_success: bool,
    pub on_warning: bool,
    pub on_failure: bool,
    pub frequency: BackupNotificationFrequency,
    pub updated_at: JsDate,
    pub on_overdue: bool,
    pub overdue_grace_hours: f64,
    #[model(rest)]
    pub rest: Rest,
}
