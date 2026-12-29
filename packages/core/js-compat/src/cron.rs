use std::fmt;

use crate::luxon::{DateTime, Units};
use crate::numbers::parse_int_decimal;
use crate::utf16::is_js_space;
use crate::{Civil, JsDate, Zone};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CronField {
    Second,
    Minute,
    Hour,
    DayOfMonth,
    Month,
    DayOfWeek,
}

const FIELDS: [CronField; 6] = [
    CronField::Second,
    CronField::Minute,
    CronField::Hour,
    CronField::DayOfMonth,
    CronField::Month,
    CronField::DayOfWeek,
];

impl CronField {
    fn name(self) -> &'static str {
        match self {
            Self::Second => "second",
            Self::Minute => "minute",
            Self::Hour => "hour",
            Self::DayOfMonth => "dayOfMonth",
            Self::Month => "month",
            Self::DayOfWeek => "dayOfWeek",
        }
    }

    fn range(self) -> (u64, u64) {
        match self {
            Self::Second | Self::Minute => (0, 59),
            Self::Hour => (0, 23),
            Self::DayOfMonth => (1, 31),
            Self::Month => (1, 12),
            Self::DayOfWeek => (0, 7),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CronError {
    UnknownAlias(String),
    TooFewFields,
    TooManyFields,
    InvalidWildcard(String),
    StepOfZero(CronField),
    InvalidRange(CronField),
    OutOfRange(String),
    Unparsable(CronField),
    InvalidDate,
    NoExecutionDate { zone: String, source: String, now: JsDate },
}

impl CronError {
    /// The message of the JavaScript `CronError`; `system` is the zone of the process.
    pub fn message(&self, system: &Zone) -> String {
        match self {
            Self::UnknownAlias(alias) => format!("Unknown alias: {alias}"),
            Self::TooFewFields => "Too few fields".to_owned(),
            Self::TooManyFields => "Too many fields".to_owned(),
            Self::InvalidWildcard(field) => format!("Field ({field}) has an invalid wildcard expression"),
            Self::StepOfZero(field) => format!("Field ({}) has a step of zero", field.name()),
            Self::InvalidRange(field) => format!("Field ({}) has an invalid range", field.name()),
            Self::OutOfRange(value) => format!("Field value ({value}) is out of range"),
            Self::Unparsable(field) => format!("Field ({}) cannot be parsed", field.name()),
            Self::InvalidDate => "ERROR: You specified an invalid date.".to_owned(),
            Self::NoExecutionDate { zone, source, now } => format!(
                "Something went wrong. No execution date was found in the next 8 years.\n\
                 \t\t\t\t\t\t\tPlease provide the following string if you would like to help debug:\n\
                 \t\t\t\t\t\t\tTime Zone: {zone} - Cron String: {source} - UTC offset: 0 - current Date: {}",
                DateTime::new(*now, system).to_iso_with_offset()
            ),
        }
    }
}

impl fmt::Display for CronError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message(&Zone::utc()))
    }
}

impl std::error::Error for CronError {}

const PRESETS: [(&str, &str); 9] = [
    ("@yearly", "0 0 0 1 1 *"),
    ("@monthly", "0 0 0 1 * *"),
    ("@weekly", "0 0 0 * * 0"),
    ("@daily", "0 0 0 * * *"),
    ("@hourly", "0 0 * * * *"),
    ("@minutely", "0 * * * * *"),
    ("@secondly", "* * * * * *"),
    ("@weekdays", "0 0 0 * * 1-5"),
    ("@weekends", "0 0 0 * * 0,6"),
];

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Values {
    bits: u64,
    is_full: bool,
}

impl Values {
    fn contains(self, value: i64) -> bool {
        self.bits >> value & 1 == 1
    }

    fn admits(self, value: i64) -> bool {
        self.is_full || self.contains(value)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CronTime {
    source: String,
    second: Values,
    minute: Values,
    hour: Values,
    day_of_month: Values,
    month: Values,
    day_of_week: Values,
}

impl CronTime {
    pub fn parse(source: &str) -> Result<Self, CronError> {
        let lowered = source.to_lowercase();
        let expression = PRESETS.iter().find(|(name, _)| *name == lowered).map_or(lowered.as_str(), |(_, cron)| cron);
        let expression = replace_aliases(expression)?;
        let units: Vec<&str> = expression.split(is_js_space).filter(|unit| !unit.is_empty()).collect();
        let units: [&str; 6] = match *units.as_slice() {
            [_, _, _, _, _, _, _, ..] => return Err(CronError::TooManyFields),
            [second, minute, hour, day, month, weekday] => [second, minute, hour, day, month, weekday],
            [minute, hour, day, month, weekday] => ["0", minute, hour, day, month, weekday],
            _ => return Err(CronError::TooFewFields),
        };
        let mut parsed = [Values { bits: 0, is_full: false }; 6];
        for ((field, unit), values) in FIELDS.into_iter().zip(units).zip(&mut parsed) {
            *values = parse_field(field, unit)?;
        }
        let [second, minute, hour, day_of_month, month, day_of_week] = parsed;
        Ok(Self { source: source.to_owned(), second, minute, hour, day_of_month, month, day_of_week })
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    /// `getNextDateFrom(start, zone)`: strictly later than the second `start` is in. The search gives up
    /// eight years after `now`, and `now` also decides Luxon's first guess of the offset.
    ///
    /// The hour after a repeated hour runs twice when the clocks go back, the first time an hour early.
    pub fn next_date_from(&self, start: JsDate, zone: &Zone, now: JsDate) -> Result<JsDate, CronError> {
        let mut wall = start.fields_in(zone);
        wall.millisecond = 0;
        if !is_parsable(wall) {
            return Err(CronError::InvalidDate);
        }
        let limit = DateTime::new(now, &Zone::utc()).plus(Units { years: 8, ..Units::default() }).to_date();
        let expected = self.next_wall_time(wall, limit).ok_or_else(|| CronError::NoExecutionDate {
            zone: zone.name().to_owned(),
            source: self.source.clone(),
            now,
        })?;
        if !is_parsable(expected) {
            return Err(CronError::InvalidDate);
        }
        Ok(resolve_wall_time(expected, start, zone, now))
    }

    fn matches_day(&self, at: Civil, weekday: i64) -> bool {
        let day_listed = self.day_of_month.contains(at.day);
        let weekday_listed = self.day_of_week.contains(weekday);
        let day_restricted = !self.day_of_month.is_full;
        let weekday_restricted = !self.day_of_week.is_full;
        let day_fails = !day_listed && day_restricted && !(weekday_listed && weekday_restricted);
        let weekday_fails = !weekday_listed && weekday_restricted && !(day_listed && day_restricted);
        !day_fails && !weekday_fails
    }

    fn next_wall_time(&self, start: Civil, limit: JsDate) -> Option<Civil> {
        let first = start.to_utc();
        let mut at = start;
        loop {
            let instant = at.to_utc();
            if instant > limit {
                return None;
            }
            let next = if !self.month.admits(at.month) {
                Civil::date(at.year, at.month + 1, 1)
            } else if !self.matches_day(at, instant.utc_weekday()) {
                Civil::date(at.year, at.month, at.day + 1)
            } else if !self.hour.admits(at.hour) {
                Civil { hour: at.hour + 1, minute: 0, second: 0, ..at }
            } else if !self.minute.admits(at.minute) {
                Civil { minute: at.minute + 1, second: 0, ..at }
            } else if instant == first || !self.second.admits(at.second) {
                Civil { second: at.second + 1, ..at }
            } else {
                return Some(at);
            };
            at = next.to_utc().utc_fields();
        }
    }
}

/// Luxon's `yyyy-M-d H:m:s` reads exactly four digits of year.
fn is_parsable(at: Civil) -> bool {
    (1000..=9999).contains(&at.year)
}

fn resolve_wall_time(expected: Civil, start: JsDate, zone: &Zone, now: JsDate) -> JsDate {
    let minutes = |minutes| Units { minutes, ..Units::default() };
    let hours = |hours| Units { hours, ..Units::default() };
    let mut date = DateTime::from_civil(expected, zone, now);
    let january = DateTime::from_civil(Civil::date(date.fields().year, 1, 1), zone, now).offset_millis();
    let fields = date.fields();
    if (expected.hour, expected.minute) != (fields.hour, fields.minute) && january != date.offset_millis() {
        loop {
            let earlier = date.minus(minutes(1));
            if earlier.offset_millis() == january {
                return date.to_date();
            }
            date = earlier;
        }
    }
    let hour_before = date.minus(hours(1));
    let two_hours_before = date.minus(hours(2));
    let hour_repeats =
        hour_before.fields().hour == fields.hour || two_hours_before.fields().hour == hour_before.fields().hour;
    if hour_repeats && hour_before.to_date() > start {
        date = hour_before;
    }
    let half_hour_before = date.minus(minutes(30));
    let half_hour_minute = half_hour_before.fields().minute;
    let minute_repeats = half_hour_minute == date.fields().minute || hour_before.fields().minute == half_hour_minute;
    if minute_repeats && half_hour_before.to_date() > start {
        date = half_hour_before;
    }
    date.to_date()
}

fn alias_value(alias: &str) -> Option<usize> {
    MONTHS
        .iter()
        .position(|month| *month == alias)
        .map(|index| index + 1)
        .or_else(|| WEEKDAYS.iter().position(|weekday| *weekday == alias))
}

fn replace_aliases(expression: &str) -> Result<String, CronError> {
    let mut out = String::with_capacity(expression.len());
    let mut rest = expression;
    while let Some(character) = rest.chars().next() {
        let letters = rest.bytes().take(3).take_while(u8::is_ascii_lowercase).count();
        if letters == 0 {
            out.push(character);
            rest = &rest[character.len_utf8()..];
            continue;
        }
        let (alias, remaining) = rest.split_at(letters);
        let value = alias_value(alias).ok_or_else(|| CronError::UnknownAlias(alias.to_owned()))?;
        out.push_str(&value.to_string());
        rest = remaining;
    }
    Ok(out)
}

fn parse_field(field: CronField, text: &str) -> Result<Values, CronError> {
    let (low, high) = field.range();
    if let Some(part) = text.split(',').find(|part| part.find('*').is_some_and(|index| index > 0)) {
        return Err(CronError::InvalidWildcard(part.to_owned()));
    }
    let text = text.replace('*', &format!("{low}-{high}"));
    let mut bits = 0;
    for range in text.split(',') {
        let (from, to, step) = parse_range(range).ok_or(CronError::Unparsable(field))?;
        if step == Some(0.0) {
            return Err(CronError::StepOfZero(field));
        }
        if to.is_some_and(|to| from > to) {
            return Err(CronError::InvalidRange(field));
        }
        if from < low as f64 || to.unwrap_or(from) > high as f64 {
            return Err(CronError::OutOfRange(text));
        }
        let to = to.map_or(if step.is_some() { high } else { from as u64 }, |to| to as u64);
        bits |= (from as u64..=to).step_by(step.unwrap_or(1.0) as usize).fold(0, |bits, value| bits | 1u64 << value);
    }
    if field == CronField::DayOfWeek {
        bits = (bits | bits >> 7) & 0x7f;
    }
    let size = if field == CronField::DayOfWeek { 7 } else { high - low + 1 };
    Ok(Values { bits, is_full: u64::from(bits.count_ones()) == size })
}

fn parse_range(text: &str) -> Option<(f64, Option<f64>, Option<f64>)> {
    let (range, step) = text.split_once('/').map_or((text, None), |(range, step)| (range, Some(step)));
    let (from, to) = range.split_once('-').map_or((range, None), |(from, to)| (from, Some(to)));
    let optional = |text: Option<&str>| text.map_or(Some(None), |text| number(text).map(Some));
    Some((number(from)?, optional(to)?, optional(step)?))
}

fn number(digits: &str) -> Option<f64> {
    let is_number = !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit());
    is_number.then(|| parse_int_decimal(digits))
}
