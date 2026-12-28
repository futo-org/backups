use backups_shared::constants::{MS_PER_DAY, SECONDS_PER_DAY};
use js_compat::JsDate;

use crate::repositories::backup_notification::BackupNotificationPreferences;
use crate::schema::enums::BackupNotificationFrequency;
use crate::utils::openapi::OpenApiOptions;

pub const BILLING_GRACE_PERIOD_DAYS: i64 = 7;
pub const BILLING_RETENTION_DAYS: i64 = 30;
pub const BILLING_DELETION_DAYS: i64 = 90;
pub const BILLING_REMINDER_DAYS: [i64; 4] = [14, 7, 3, 1];
pub const BILLING_NOTICE_LOOKBACK_DAYS: i64 = 7;
pub const PAYMENT_PENDING_MS: i64 = 15 * 60_000;
pub const IP_CONFIRMATION_MS: i64 = 60 * 60_000;
pub const RECONCILE_DAYS: i64 = 35;
pub const PAID_AT_BACKFILL_LIMIT: i64 = 200;
pub const NEVER_METERED: JsDate = JsDate(0);
pub const STRIPE_MAX_EVENT_AGE_DAYS: i64 = 35;
pub const STRIPE_DECIMAL_PLACES: u8 = 12;
pub const PRICE_UNIT: &str = "TB-month";
pub const MB: f64 = 1_000_000.0;
pub const MB_PER_TB: f64 = 1_000_000.0;
pub const SECONDS_PER_MONTH: f64 = (365.25 / 12.0) * SECONDS_PER_DAY as f64;
pub const INVITE_TTL_MS: i64 = 14 * MS_PER_DAY;
pub const REGION_GROUPINGS: [&str; 7] = ["EU", "EZ", "QO", "UN", "XA", "XB", "ZZ"];

pub const DEFAULT_BACKUP_NOTIFICATIONS: BackupNotificationPreferences = BackupNotificationPreferences {
    on_success: false,
    on_warning: false,
    on_failure: true,
    frequency: BackupNotificationFrequency::StatusChange,
    on_overdue: true,
    overdue_grace_hours: 24.0,
};

pub const INVITE_SOURCES: [&str; 3] = ["discord", "email", "other"];
pub const INVITE_STATES: [&str; 3] = ["staged", "invited", "used"];

pub const API_OPENAPI: OpenApiOptions =
    OpenApiOptions { title: "yucca", description: "yucca API", output_path: "../yucca-api-client/openapi-specs.json" };
pub const ADMIN_OPENAPI: OpenApiOptions = OpenApiOptions {
    title: "yucca-admin",
    description: "yucca admin API",
    output_path: "../admin-web/openapi-specs.json",
};
