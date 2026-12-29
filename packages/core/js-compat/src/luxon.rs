use crate::date::{days_in_month, iso_year};
use crate::{Civil, JsDate, Zone};

/// The part of Luxon 3.7.2's `DateTime` the code base relies on, including how it picks an offset for wall
/// clock times that a DST change skips or repeats.
#[derive(Clone, Copy, Debug)]
pub struct DateTime<'z> {
    at: JsDate,
    offset: i64,
    zone: &'z Zone,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Units {
    pub years: i64,
    pub months: i64,
    pub weeks: i64,
    pub days: i64,
    pub hours: i64,
    pub minutes: i64,
    pub seconds: i64,
    pub milliseconds: i64,
}

impl Units {
    fn negated(self) -> Self {
        Self {
            years: -self.years,
            months: -self.months,
            weeks: -self.weeks,
            days: -self.days,
            hours: -self.hours,
            minutes: -self.minutes,
            seconds: -self.seconds,
            milliseconds: -self.milliseconds,
        }
    }

    /// `Duration.fromObject(units).toMillis()`, where a month is 30 days and a year is 365.
    pub fn to_millis(self) -> i64 {
        let days = self.years * 365 + self.months * 30 + self.weeks * 7 + self.days;
        days * crate::date::MS_PER_DAY + self.clock_millis()
    }

    fn clock_millis(self) -> i64 {
        ((self.hours * 60 + self.minutes) * 60 + self.seconds) * 1000 + self.milliseconds
    }
}

fn fix_offset(local: i64, guess: i64, zone: &Zone) -> (JsDate, i64) {
    let first = JsDate(local - guess);
    let second_offset = zone.offset_at(first);
    if second_offset == guess {
        return (first, guess);
    }
    let second = JsDate(local - second_offset);
    let third_offset = zone.offset_at(second);
    if third_offset == second_offset {
        return (second, second_offset);
    }
    (JsDate(local - second_offset.min(third_offset)), second_offset.max(third_offset))
}

impl<'z> DateTime<'z> {
    pub fn new(at: JsDate, zone: &'z Zone) -> Self {
        Self { at, offset: zone.offset_at(at), zone }
    }

    /// `DateTime.fromObject(fields, { zone })`. The offset in force at `now` is Luxon's first guess, so it
    /// decides which of two repeated wall clock times is meant.
    pub fn from_civil(fields: Civil, zone: &'z Zone, now: JsDate) -> Self {
        let (at, offset) = fix_offset(fields.to_utc().millis(), zone.offset_at(now), zone);
        Self { at, offset, zone }
    }

    pub fn to_date(self) -> JsDate {
        self.at
    }

    pub fn to_millis(self) -> i64 {
        self.at.millis()
    }

    pub fn offset_millis(self) -> i64 {
        self.offset
    }

    pub fn fields(self) -> Civil {
        JsDate(self.at.millis() + self.offset).utc_fields()
    }

    pub fn plus(self, units: Units) -> Self {
        let mut fields = self.fields();
        let months = (fields.year + units.years) * 12 + fields.month - 1 + units.months;
        fields.year = months.div_euclid(12);
        fields.month = months.rem_euclid(12) + 1;
        fields.day = fields.day.min(days_in_month(fields.year, fields.month)) + units.days + units.weeks * 7;
        let (at, _) = fix_offset(fields.to_utc().millis(), self.offset, self.zone);
        let at = JsDate(at.millis() + units.clock_millis());
        if at == self.at { self } else { Self::new(at, self.zone) }
    }

    pub fn minus(self, units: Units) -> Self {
        self.plus(units.negated())
    }

    pub fn to_iso(self) -> String {
        if self.zone.is_fixed_utc() { self.iso_fields() + "Z" } else { self.to_iso_with_offset() }
    }

    /// The process zone never prints as `Z`, even when it is UTC.
    pub(crate) fn to_iso_with_offset(self) -> String {
        let sign = if self.offset < 0 { '-' } else { '+' };
        let minutes = self.offset.abs() / 60_000;
        format!("{}{sign}{:02}:{:02}", self.iso_fields(), minutes / 60, minutes % 60)
    }

    fn iso_fields(self) -> String {
        let at = self.fields();
        format!(
            "{}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}",
            iso_year(at.year),
            at.month,
            at.day,
            at.hour,
            at.minute,
            at.second,
            at.millisecond
        )
    }
}

/// `Duration.fromMillis(millis).rescale().toHuman({ unitDisplay: 'short' })`: four weeks make a month and
/// twelve months a year.
pub fn duration_to_human(millis: i64) -> String {
    const UNITS: [(i64, &str, &str); 8] = [
        (1000, "ms", "ms"),
        (60, "sec", "sec"),
        (60, "min", "min"),
        (24, "hr", "hr"),
        (7, "day", "days"),
        (4, "wk", "wks"),
        (12, "mth", "mths"),
        (i64::MAX, "yr", "yrs"),
    ];
    let mut rest = millis;
    let mut parts = Vec::with_capacity(UNITS.len());
    for (size, singular, plural) in UNITS {
        let value = rest % size;
        rest /= size;
        if value != 0 {
            let unit = if value.abs() == 1 { singular } else { plural };
            parts.push(format!("{} {unit}", value));
        }
    }
    parts.reverse();
    parts.join(", ")
}
