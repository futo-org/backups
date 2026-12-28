use component::Error;
use js_compat::{JsDate, JsError, JsValue, Zone, parse_date};

pub(crate) use js_compat::intl::to_locale_string;
pub(crate) use js_compat::numbers::to_number;
pub(crate) use js_compat::utf16::{is_js_space as is_space, len as utf16_len, trim, trim_end};

pub(crate) fn max(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() {
        f64::NAN
    } else if left == right {
        if left.is_sign_positive() { left } else { right }
    } else {
        left.max(right)
    }
}

pub(crate) fn min(left: f64, right: f64) -> f64 {
    -max(-left, -right)
}

pub(crate) fn error(error: JsError) -> Error {
    Error::new(error.name, error.message)
}

pub(crate) fn json_parse(text: &str) -> Result<JsValue, Error> {
    js_compat::json_parse(text).map_err(error)
}

pub(crate) fn decode_utf8(bytes: &[u8]) -> String {
    const BYTE_ORDER_MARK: &[u8] = &[0xef, 0xbb, 0xbf];
    String::from_utf8_lossy(bytes.strip_prefix(BYTE_ORDER_MARK).unwrap_or(bytes)).into_owned()
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

struct Digits<'a>(&'a [u8]);

impl Digits<'_> {
    fn number(&mut self, length: usize, range: std::ops::RangeInclusive<i64>) -> Option<i64> {
        let (digits, rest) = self.0.split_at_checked(length)?;
        let value = digits
            .iter()
            .try_fold(0, |value, byte| byte.is_ascii_digit().then(|| value * 10 + i64::from(byte - b'0')))?;
        self.0 = rest;
        range.contains(&value).then_some(value)
    }

    fn accept(&mut self, byte: u8) -> Option<()> {
        self.0 = self.0.strip_prefix(&[byte])?;
        Some(())
    }

    fn fraction(&mut self) -> Option<()> {
        let length = self.0.iter().take_while(|byte| byte.is_ascii_digit()).count();
        self.0 = &self.0[length..];
        (length > 0).then_some(())
    }

    fn offset(&mut self) -> Option<()> {
        if self.0 == b"Z" {
            return Some(());
        }
        self.accept(b'+').or_else(|| self.accept(b'-'))?;
        self.number(2, 0..=23)?;
        self.accept(b':')?;
        self.number(2, 0..=59)?;
        self.0.is_empty().then_some(())
    }
}

fn check_iso_datetime(text: &str) -> Option<()> {
    let mut digits = Digits(text.as_bytes());
    let year = digits.number(4, 0..=9999)?;
    digits.accept(b'-')?;
    let month = digits.number(2, 1..=12)?;
    digits.accept(b'-')?;
    digits.number(2, 1..=days_in_month(year, month))?;
    digits.accept(b'T')?;
    digits.number(2, 0..=23)?;
    digits.accept(b':')?;
    digits.number(2, 0..=59)?;
    if digits.accept(b':').is_some() {
        digits.number(2, 0..=59)?;
        if digits.accept(b'.').is_some() {
            digits.fraction()?;
        }
    }
    digits.offset()
}

pub(crate) fn parse_iso_datetime(text: &str) -> Option<JsDate> {
    check_iso_datetime(text)?;
    parse_date(text, &Zone::utc())
}
