use jiff::Timestamp;
use jiff::tz::TimeZone;

use crate::JsDate;
use crate::tables::LOCAL_ZONES;

/// Names ICU accepts that the IANA database does not have, with the zone whose rules they follow.
const ICU_ONLY: [(&str, &str); 34] = [
    ("ACT", "Australia/Darwin"),
    ("AET", "Australia/Sydney"),
    ("AGT", "America/Argentina/Buenos_Aires"),
    ("ART", "Africa/Cairo"),
    ("AST", "America/Anchorage"),
    ("BET", "America/Sao_Paulo"),
    ("BST", "Asia/Dhaka"),
    ("CAT", "Africa/Maputo"),
    ("CNT", "America/St_Johns"),
    ("CST", "America/Chicago"),
    ("CTT", "Asia/Shanghai"),
    ("EAT", "Africa/Nairobi"),
    ("ECT", "Europe/Paris"),
    ("IET", "America/Indiana/Indianapolis"),
    ("IST", "Asia/Kolkata"),
    ("JST", "Asia/Tokyo"),
    ("MIT", "Pacific/Apia"),
    ("NET", "Asia/Yerevan"),
    ("NST", "Pacific/Auckland"),
    ("PLT", "Asia/Karachi"),
    ("PNT", "America/Phoenix"),
    ("PRT", "America/Puerto_Rico"),
    ("PST", "America/Los_Angeles"),
    ("SST", "Pacific/Guadalcanal"),
    ("VST", "Asia/Ho_Chi_Minh"),
    ("US/Pacific-New", "America/Los_Angeles"),
    ("Canada/East-Saskatchewan", "America/Regina"),
    ("SystemV/AST4", "Etc/GMT+4"),
    ("SystemV/CST6", "Etc/GMT+6"),
    ("SystemV/EST5", "Etc/GMT+5"),
    ("SystemV/HST10", "Etc/GMT+10"),
    ("SystemV/MST7", "Etc/GMT+7"),
    ("SystemV/PST8", "Etc/GMT+8"),
    ("SystemV/YST9", "Etc/GMT+9"),
];

const SYSTEM_V: [(&str, &str); 6] = [
    ("SystemV/AST4ADT", "AST4ADT,M4.5.0,M10.5.0"),
    ("SystemV/CST6CDT", "CST6CDT,M4.5.0,M10.5.0"),
    ("SystemV/EST5EDT", "EST5EDT,M4.5.0,M10.5.0"),
    ("SystemV/MST7MDT", "MST7MDT,M4.5.0,M10.5.0"),
    ("SystemV/PST8PDT", "PST8PDT,M4.5.0,M10.5.0"),
    ("SystemV/YST9YDT", "YST9YDT,M4.5.0,M10.5.0"),
];

/// The start of the year 9000. Later instants are looked up a whole number of 400-year cycles earlier.
const LAST_SECOND: i64 = 221_845_392_000;

/// The name `Intl` gives the local time zone when the environment variable `TZ` has this value, if it has one.
pub fn local_zone_name(variable: &str) -> Option<&str> {
    if variable.is_empty() {
        return Some("Etc/Unknown");
    }
    let name = variable.strip_prefix(':').unwrap_or(variable);
    let name = ["posix/", "right/"].iter().find_map(|prefix| name.strip_prefix(prefix)).unwrap_or(name);
    if let Ok(index) = LOCAL_ZONES.binary_search_by_key(&name, |(alias, _)| alias) {
        return Some(LOCAL_ZONES[index].1);
    }
    jiff_tzdb::get(name).map(|(known, _)| known).filter(|known| *known == name)
}

#[derive(Clone, Debug)]
pub struct Zone {
    name: String,
    rules: Rules,
}

#[derive(Clone, Debug)]
enum Rules {
    Fixed { offset: i64, named: bool },
    Iana(TimeZone),
}

fn iana(name: &str) -> Option<TimeZone> {
    if name.eq_ignore_ascii_case("factory") {
        return None;
    }
    if let Some((_, rule)) = SYSTEM_V.iter().find(|(alias, _)| alias.eq_ignore_ascii_case(name)) {
        return TimeZone::posix(rule).ok();
    }
    let (canonical, data) = jiff_tzdb::get(name).or_else(|| {
        let (_, target) = ICU_ONLY.iter().find(|(alias, _)| alias.eq_ignore_ascii_case(name))?;
        jiff_tzdb::get(target)
    })?;
    TimeZone::tzif(canonical, data).ok()
}

fn numeric_offset(text: &str) -> Option<i64> {
    let (sign, rest) =
        if let Some(rest) = text.strip_prefix('+') { (1, rest) } else { (-1, text.strip_prefix(['-', '\u{2212}'])?) };
    let digits: Vec<i64> = match rest.as_bytes() {
        [a, b] => vec![*a, *b, b'0', b'0'],
        [a, b, c, d] | [a, b, b':', c, d] => vec![*a, *b, *c, *d],
        _ => return None,
    }
    .into_iter()
    .map(|digit| digit.is_ascii_digit().then(|| i64::from(digit - b'0')))
    .collect::<Option<_>>()?;
    let (hours, minutes) = (digits[0] * 10 + digits[1], digits[2] * 10 + digits[3]);
    (hours < 24 && minutes < 60).then_some(sign * (hours * 60 + minutes) * 60_000)
}

fn utc_offset(lowered: &str) -> Option<i64> {
    let rest = lowered.strip_prefix("utc")?;
    if rest.is_empty() {
        return Some(0);
    }
    let sign = if rest.starts_with('-') { -1 } else { 1 };
    let rest = rest.strip_prefix(['+', '-'])?;
    let (hours, minutes) = rest.split_once(':').unwrap_or((rest, "00"));
    let is_number = |text: &str| text.bytes().all(|byte| byte.is_ascii_digit());
    if !(1..=2).contains(&hours.len()) || minutes.len() != 2 || !is_number(hours) || !is_number(minutes) {
        return None;
    }
    Some(sign * (hours.parse::<i64>().ok()? * 60 + minutes.parse::<i64>().ok()?) * 60_000)
}

impl Zone {
    /// Luxon's zone names: `UTC`, `GMT`, `UTC±H[H][:MM]`, then any `Intl` time zone. `local`, `system` and
    /// `default` depend on the process and are not resolved here.
    pub fn parse(name: &str) -> Option<Self> {
        let lowered = name.to_lowercase();
        let fixed = if lowered == "gmt" { Some(0) } else { utc_offset(&lowered) };
        if let Some(offset) = fixed {
            return Some(Self { name: name.to_owned(), rules: Rules::Fixed { offset, named: true } });
        }
        Self::parse_iana(name)
    }

    /// The names `Intl.DateTimeFormat` and `IANAZone.isValidZone` accept.
    pub fn parse_iana(name: &str) -> Option<Self> {
        let rules = match numeric_offset(name) {
            Some(offset) => Rules::Fixed { offset, named: false },
            None => Rules::Iana(iana(name)?),
        };
        Some(Self { name: name.to_owned(), rules })
    }

    pub fn is_valid_iana(name: &str) -> bool {
        Self::parse_iana(name).is_some()
    }

    pub fn utc() -> Self {
        Self { name: "UTC".to_owned(), rules: Rules::Fixed { offset: 0, named: true } }
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn offset_at(&self, at: JsDate) -> i64 {
        match &self.rules {
            Rules::Fixed { offset, .. } => *offset,
            Rules::Iana(zone) => {
                const GREGORIAN_CYCLE: i64 = 146_097 * 86_400;
                let mut second = at.millis().div_euclid(1000).max(Timestamp::MIN.as_second());
                if second > LAST_SECOND {
                    second = LAST_SECOND - GREGORIAN_CYCLE + (second - LAST_SECOND) % GREGORIAN_CYCLE;
                }
                Timestamp::from_second(second).map_or(0, |at| i64::from(zone.to_offset(at).seconds()) * 1000)
            }
        }
    }

    pub(crate) fn is_fixed_utc(&self) -> bool {
        matches!(self.rules, Rules::Fixed { offset: 0, named: true })
    }
}
