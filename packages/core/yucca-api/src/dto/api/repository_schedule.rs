use backups_shared::constants::SECONDS_PER_DAY;
use component::Model;
use http_server::schema::{Zod, int};
use js_compat::JsValue;

use crate::utils::backup_schedule::is_recurring;

fn is_valid_schedule(schedule: &JsValue) -> bool {
    let field = |key| schedule.get(key).and_then(JsValue::as_str).unwrap_or_default();
    is_recurring(field("cron"), field("timezone"))
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(.refine(is_valid_schedule).error("Invalid cron expression or time zone").error_path(["cron"]))]
pub struct BackupScheduleDto {
    #[zod(.max(255).describe("Cron expression, with an optional leading seconds field."))]
    pub cron: String,
    #[zod(.max(64).describe("IANA time zone the cron expression is evaluated in."))]
    pub timezone: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct RepositoryScheduleRequestDto {
    #[zod(.max(32).describe("Empty when backups only run manually."))]
    pub schedules: Vec<BackupScheduleDto>,
    pub paused: bool,
    #[zod(int().min(0).max(30.0 * SECONDS_PER_DAY as f64).default(0.0).describe(
        "How long the client may hold a scheduled run back, such as while waiting for power or Wi-Fi."
    ))]
    pub grace_seconds: f64,
}
