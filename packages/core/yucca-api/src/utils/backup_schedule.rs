use component::{Ctx, Error, Model, Result, js_function};
use indexmap::IndexMap;
use js_compat::cron::{CronError, CronTime};
use js_compat::{JsDate, Zone, locale_compare};

use crate::schema::enums::BackupStatus;
pub use crate::schema::tables::repository_schedule::BackupSchedule;
use crate::utils::js;

const MS_PER_HOUR: f64 = 3_600_000.0;
pub const RUNNING_BACKUP_PATIENCE_MS: i64 = 72 * 3_600_000;
pub const SUCCESSFUL_BACKUP_STATUSES: [BackupStatus; 2] = [BackupStatus::Complete, BackupStatus::Warn];

#[derive(Clone, Debug, Model)]
pub struct ScheduledRepository {
    pub schedules: Vec<BackupSchedule>,
    pub grace_seconds: f64,
    pub overdue_grace_hours: f64,
    pub schedule_updated_at: JsDate,
    pub last_successful_backup: Option<JsDate>,
    pub last_started: Option<JsDate>,
    pub last_backup: Option<JsDate>,
    pub last_backup_status: Option<BackupStatus>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct AttemptCounts {
    pub failed: f64,
    pub skipped: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(tag = "kind")]
pub enum OverdueCause {
    Silent { last_seen: Option<JsDate> },
    Running { started_at: JsDate },
    Failing { failures: f64 },
    Cancelled,
    Skipped { skips: f64 },
}

pub(crate) fn system_zone(ctx: &Ctx) -> Zone {
    Zone::parse(&ctx.os.time_zone()).unwrap_or_else(Zone::utc)
}

fn is_system_zone(name: &str) -> bool {
    name.is_empty() || ["default", "local", "system"].iter().any(|local| name.eq_ignore_ascii_case(local))
}

fn next_run(ctx: &Ctx, schedule: &BackupSchedule, after: JsDate) -> Result<JsDate> {
    let error = |error: CronError| Error::new("CronError", error.message(&system_zone(ctx))).with_name("Error");
    let zone = match schedule.timezone.as_str() {
        name if is_system_zone(name) => Some(system_zone(ctx)),
        name => Zone::parse(name),
    };
    let zone = zone.ok_or_else(|| Error::new("CronError", "Invalid timezone.").with_name("Error"))?;
    let time = CronTime::parse(&schedule.cron).map_err(error)?;
    time.next_date_from(after, &zone, ctx.now()).map_err(error)
}

#[js_function]
pub fn is_valid_schedule(ctx: &Ctx, schedule: &BackupSchedule) -> bool {
    Zone::is_valid_iana(&schedule.timezone) && next_run(ctx, schedule, ctx.now()).is_ok()
}

/// Whether `is_valid_schedule` accepts the schedule. Validation has no clock, and needs none: every
/// schedule that ever runs does so within eight years of any date before 2096.
pub(crate) fn is_recurring(cron: &str, timezone: &str) -> bool {
    const ANY_DATE: JsDate = JsDate(1_767_225_600_000);
    let runs =
        |zone: Zone| CronTime::parse(cron).and_then(|time| time.next_date_from(ANY_DATE, &zone, ANY_DATE)).is_ok();
    Zone::parse_iana(timezone).is_some_and(runs)
}

#[js_function]
pub fn next_run_after(ctx: &Ctx, schedules: &[BackupSchedule], after: JsDate) -> Result<Option<JsDate>> {
    let runs = schedules.iter().map(|schedule| next_run(ctx, schedule, after)).collect::<Result<Vec<_>>>()?;
    Ok(runs.into_iter().min())
}

fn latest(dates: [Option<JsDate>; 2]) -> JsDate {
    let [left, right] = dates.map(|date| date.unwrap_or(JsDate(0)));
    left.max(right)
}

#[js_function]
pub fn overdue_reference(repository: &ScheduledRepository) -> JsDate {
    latest([Some(repository.schedule_updated_at), repository.last_successful_backup])
}

fn is_still_running(repository: &ScheduledRepository, now: JsDate) -> bool {
    repository.last_backup_status == Some(BackupStatus::Incomplete)
        && repository.last_started.is_some_and(|started| now.millis() - started.millis() < RUNNING_BACKUP_PATIENCE_MS)
}

#[js_function]
pub fn overdue_since(ctx: &Ctx, repository: &ScheduledRepository, now: JsDate) -> Result<Option<JsDate>> {
    let Some(expected) = next_run_after(ctx, &repository.schedules, overdue_reference(repository))? else {
        return Ok(None);
    };
    let grace = repository.grace_seconds * 1000.0 + repository.overdue_grace_hours * MS_PER_HOUR;
    let deadline = js::date(expected.millis() as f64 + grace)?;
    Ok((deadline <= now && !is_still_running(repository, now)).then_some(deadline))
}

#[js_function]
pub fn overdue_cause(repository: &ScheduledRepository, attempts_since_reference: AttemptCounts) -> OverdueCause {
    let reference = overdue_reference(repository);
    let finished_since = repository.last_backup.is_some_and(|last_backup| last_backup > reference);
    match (repository.last_backup_status, repository.last_started) {
        (Some(BackupStatus::Incomplete), Some(started_at)) => return OverdueCause::Running { started_at },
        (Some(BackupStatus::Failed), _) if finished_since => {
            return OverdueCause::Failing { failures: attempts_since_reference.failed };
        }
        (Some(BackupStatus::Cancelled), _) if finished_since => return OverdueCause::Cancelled,
        _ => {}
    }
    if attempts_since_reference.skipped > 0.0 {
        return OverdueCause::Skipped { skips: attempts_since_reference.skipped };
    }
    let last_seen = repository
        .last_started
        .or(repository.last_backup)
        .map(|_| latest([repository.last_started, repository.last_backup]));
    OverdueCause::Silent { last_seen }
}

#[js_function]
pub fn normalize_schedules(schedules: &[BackupSchedule]) -> Vec<BackupSchedule> {
    let mut unique: IndexMap<String, &BackupSchedule> =
        schedules.iter().map(|schedule| (format!("{} {}", schedule.timezone, schedule.cron), schedule)).collect();
    unique.sort_by(|left, _, right, _| locale_compare(left, right));
    unique.into_values().cloned().collect()
}
