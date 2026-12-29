use backups_shared::connections::CONNECTION_TYPES;
use component::Model;
use http_server::schema::{Schema, Zod, boolean, int};
use js_compat::JsObject;

use crate::schema::enums::BackupNotificationFrequency;

fn frequency() -> Schema {
    BackupNotificationFrequency::schema()
        .id("BackupNotificationFrequency")
        .describe("`every`: email each matching result. `change`: only when a result differs from the previous one.")
}

fn on_overdue() -> Schema {
    boolean().describe("Email when no backup succeeds by the time the reported schedule expects one.")
}

fn overdue_grace_hours() -> Schema {
    int().min(1).max(336).describe("How long after a scheduled run to wait for a successful backup before emailing.")
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BackupNotificationPreferencesDto")]
pub struct BackupNotificationPreferences {
    pub on_success: bool,
    pub on_warning: bool,
    pub on_failure: bool,
    #[zod(frequency())]
    pub frequency: BackupNotificationFrequency,
    #[zod(on_overdue())]
    pub on_overdue: bool,
    #[zod(overdue_grace_hours())]
    pub overdue_grace_hours: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BackupNotificationPreferencesUpdateDto {
    pub on_success: bool,
    pub on_warning: bool,
    pub on_failure: bool,
    #[zod(frequency())]
    pub frequency: BackupNotificationFrequency,
    #[model(optional)]
    #[zod(on_overdue().optional())]
    pub on_overdue: Option<bool>,
    #[model(optional)]
    #[zod(overdue_grace_hours().optional())]
    pub overdue_grace_hours: Option<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "ConnectionBackupNotificationsDto")]
pub struct ConnectionBackupNotifications {
    pub connection_id: String,
    pub connection_name: String,
    #[zod(.meta(JsObject::new().with("enum", CONNECTION_TYPES.to_vec())))]
    pub connection_type: String,
    #[model(rename = "override")]
    #[zod(.describe("Null when the connection uses the defaults."))]
    pub overridden: Option<BackupNotificationPreferences>,
    #[zod(.describe("A repository of this connection reported its backup schedule, so missed backups are detected."))]
    pub reports_schedule: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BackupNotificationSettingsDto {
    #[zod(.describe("Where notifications are sent."))]
    pub email: String,
    #[zod(.describe("Email delivery is configured on this deployment."))]
    pub email_enabled: bool,
    pub defaults: BackupNotificationPreferences,
    pub connections: Vec<ConnectionBackupNotifications>,
}
