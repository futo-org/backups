const MS_PER_DAY: i64 = 86_400_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct JsDate(pub i64);

impl JsDate {
    pub fn millis(self) -> i64 {
        self.0
    }

    pub fn to_iso_string(self) -> String {
        let (year, month, day) = civil_from_days(self.0.div_euclid(MS_PER_DAY));
        let time = self.0.rem_euclid(MS_PER_DAY);
        let year = match year {
            0..=9999 => format!("{year:04}"),
            _ if year < 0 => format!("-{:06}", -year),
            _ => format!("+{year:06}"),
        };
        format!(
            "{year}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
            time / 3_600_000,
            time / 60_000 % 60,
            time / 1000 % 60,
            time % 1000
        )
    }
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
