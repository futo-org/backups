use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq)]
pub struct BackupSchedule {
    pub cron: String,
    pub timezone: String,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RepositorySchedule {
    pub repository_id: String,
    pub schedules: Vec<BackupSchedule>,
    pub paused: bool,
    pub grace_seconds: f64,
    pub updated_at: JsDate,
    pub overdue_since: Option<JsDate>,
    pub overdue_notified_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
