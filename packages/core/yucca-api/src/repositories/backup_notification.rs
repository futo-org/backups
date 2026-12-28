use component::Model;

use crate::schema::enums::BackupNotificationFrequency;

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct BackupNotificationPreferences {
    pub on_success: bool,
    pub on_warning: bool,
    pub on_failure: bool,
    pub frequency: BackupNotificationFrequency,
    pub on_overdue: bool,
    pub overdue_grace_hours: f64,
}
