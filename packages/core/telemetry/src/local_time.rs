use chrono::{DateTime, FixedOffset, Local, TimeZone};
use component::EnvSource;
use js_compat::{JsDate, Zone};

use crate::env::raw;

#[derive(Clone)]
pub(crate) enum LocalTime {
    System,
    Zone(Zone),
}

impl LocalTime {
    pub(crate) fn from_env(env: &dyn EnvSource) -> Self {
        let Some(name) = raw(env, "TZ") else { return Self::System };
        let name = name.strip_prefix(':').unwrap_or(&name);
        match Zone::parse_iana(name) {
            Some(zone) => Self::Zone(zone),
            None if name.is_empty() || name.contains('/') => Self::Zone(Zone::utc()),
            None => Self::System,
        }
    }

    pub(crate) fn at(&self, millis: i64) -> Option<DateTime<FixedOffset>> {
        match self {
            Self::System => Some(Local.timestamp_millis_opt(millis).single()?.fixed_offset()),
            Self::Zone(zone) => {
                let seconds = i32::try_from(zone.offset_at(JsDate(millis)) / 1000).ok()?;
                FixedOffset::east_opt(seconds)?.timestamp_millis_opt(millis).single()
            }
        }
    }
}
