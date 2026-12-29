use crate::Zone;

pub const MS_PER_DAY: i64 = 86_400_000;
const MAX_TIME: f64 = 8.64e15;

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct JsDate(pub i64);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Civil {
    pub year: i64,
    pub month: i64,
    pub day: i64,
    pub hour: i64,
    pub minute: i64,
    pub second: i64,
    pub millisecond: i64,
}

impl Civil {
    pub fn date(year: i64, month: i64, day: i64) -> Self {
        Self { year, month, day, hour: 0, minute: 0, second: 0, millisecond: 0 }
    }

    /// Out-of-range fields carry over, as in `Date.UTC`.
    pub fn to_utc(self) -> JsDate {
        let months = self.year * 12 + self.month - 1;
        let days = days_from_civil(months.div_euclid(12), months.rem_euclid(12) + 1) + self.day - 1;
        JsDate(days * MS_PER_DAY + self.hour * 3_600_000 + self.minute * 60_000 + self.second * 1000 + self.millisecond)
    }
}

impl JsDate {
    /// `new Date(millis)`; `None` is an invalid date.
    pub fn from_f64(millis: f64) -> Option<Self> {
        (millis.abs() <= MAX_TIME).then_some(Self(millis as i64))
    }

    pub fn millis(self) -> i64 {
        self.0
    }

    pub fn plus_days(self, days: i64) -> Self {
        Self(self.0 + days * MS_PER_DAY)
    }

    pub fn utc_fields(self) -> Civil {
        let (year, month, day) = civil_from_days(self.0.div_euclid(MS_PER_DAY));
        let time = self.0.rem_euclid(MS_PER_DAY);
        Civil {
            year,
            month,
            day,
            hour: time / 3_600_000,
            minute: time / 60_000 % 60,
            second: time / 1000 % 60,
            millisecond: time % 1000,
        }
    }

    pub fn fields_in(self, zone: &Zone) -> Civil {
        JsDate(self.0 + zone.offset_at(self)).utc_fields()
    }

    /// `getUTCDay()`: Sunday is 0.
    pub fn utc_weekday(self) -> i64 {
        (self.0.div_euclid(MS_PER_DAY) + 4).rem_euclid(7)
    }

    pub fn to_iso_string(self) -> String {
        let at = self.utc_fields();
        format!(
            "{}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            iso_year(at.year),
            at.month,
            at.day,
            at.hour,
            at.minute,
            at.second,
            at.millisecond
        )
    }

    pub fn to_utc_day(self) -> String {
        let mut day = self.to_iso_string();
        day.truncate(10);
        day
    }

    pub fn to_utc_string(self) -> String {
        let at = self.utc_fields();
        let sign = if at.year < 0 { "-" } else { "" };
        format!(
            "{}, {:02} {} {sign}{:04} {:02}:{:02}:{:02} GMT",
            WEEKDAYS[self.utc_weekday() as usize],
            at.day,
            month_abbreviation(at.month),
            at.year.abs(),
            at.hour,
            at.minute,
            at.second
        )
    }

    /// `Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' })`: `5 January 2027`.
    pub fn format_long(self) -> String {
        let at = self.utc_fields();
        let year = if at.year > 0 { at.year } else { 1 - at.year };
        format!("{} {} {year}", at.day, MONTHS[at.month as usize - 1])
    }

    /// `format_long` with `timeStyle: 'short'`: `5 January 2027 at 04:05`.
    pub fn format_long_with_time(self) -> String {
        let at = self.utc_fields();
        format!("{} at {:02}:{:02}", self.format_long(), at.hour, at.minute)
    }

    /// Luxon's `toUTC().toFormat("d LLL yyyy, HH:mm 'UTC'")`: `5 Jan 2027, 04:05 UTC`.
    pub fn format_short_utc(self) -> String {
        let at = self.utc_fields();
        let sign = if at.year < 0 { "-" } else { "" };
        format!(
            "{} {} {sign}{:04}, {:02}:{:02} UTC",
            at.day,
            month_abbreviation(at.month),
            at.year.abs(),
            at.hour,
            at.minute
        )
    }
}

pub(crate) fn iso_year(year: i64) -> String {
    match year {
        0..=9999 => format!("{year:04}"),
        _ if year < 0 => format!("-{:06}", -year),
        _ => format!("+{year:06}"),
    }
}

fn month_abbreviation(month: i64) -> &'static str {
    &MONTHS[month as usize - 1][..3]
}

pub(crate) fn days_from_civil(year: i64, month: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let shifted_month = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * shifted_month + 2) / 5;
    era * 146_097 + year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

pub(crate) fn days_in_month(year: i64, month: i64) -> i64 {
    days_from_civil(year + i64::from(month == 12), month % 12 + 1) - days_from_civil(year, month)
}

#[cfg(test)]
mod tests {
    use super::JsDate;

    #[test]
    fn formats_like_to_iso_string() {
        assert_eq!(JsDate(0).to_iso_string(), "1970-01-01T00:00:00.000Z");
        assert_eq!(JsDate(-1).to_iso_string(), "1969-12-31T23:59:59.999Z");
        assert_eq!(JsDate(1_709_164_800_123).to_iso_string(), "2024-02-29T00:00:00.123Z");
        assert_eq!(JsDate(253_402_300_800_000).to_iso_string(), "+010000-01-01T00:00:00.000Z");
        assert_eq!(JsDate(-62_198_755_200_000).to_iso_string(), "-000001-01-01T00:00:00.000Z");
    }
}
