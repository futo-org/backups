use std::borrow::Cow;

use crate::JsError;
use crate::tables::CURRENCIES;
use crate::utf16::to_upper_case;

/// `Intl.NumberFormat('en-US', { maximumFractionDigits })`; `en-GB` gives the same text.
pub fn format_decimal(value: f64, max_fraction: usize) -> String {
    format_rounded(value, 0, max_fraction)
}

pub fn to_locale_string(value: f64) -> String {
    format_decimal(value, 3)
}

/// `Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() })`.
pub fn format_currency(value: f64, currency: &str) -> Result<String, JsError> {
    let (code, digits, prefix) = currency_format(currency)?;
    let number = format_rounded(value, digits, digits);
    let (sign, number) = number.strip_prefix('-').map_or(("", number.as_str()), |number| ("-", number));
    let prefix = prefix.map_or_else(|| Cow::Owned(format!("{code}\u{a0}")), Cow::Borrowed);
    let prefix = if value.is_finite() { &prefix } else { prefix.trim_end_matches('\u{a0}') };
    Ok(format!("{sign}{prefix}{number}"))
}

/// `resolvedOptions().maximumFractionDigits` of the currency style.
pub fn currency_digits(currency: &str) -> Result<usize, JsError> {
    currency_format(currency).map(|(_, digits, _)| digits)
}

fn currency_format(currency: &str) -> Result<(String, usize, Option<&'static str>), JsError> {
    let code = to_upper_case(currency);
    if code.len() != 3 || !code.bytes().all(|byte| byte.is_ascii_uppercase()) {
        return Err(JsError::range(format!("Invalid currency code : {code}")));
    }
    let entry = CURRENCIES.binary_search_by_key(&code.as_str(), |(code, ..)| code).ok().map(|index| CURRENCIES[index]);
    let (_, digits, prefix) = entry.unwrap_or(("", 2, None));
    Ok((code, digits, prefix))
}

fn format_rounded(value: f64, min_fraction: usize, max_fraction: usize) -> String {
    let sign = if value.is_sign_negative() && !value.is_nan() { "-" } else { "" };
    if !value.is_finite() {
        return format!("{sign}{}", if value.is_nan() { "NaN" } else { "∞" });
    }
    let (digits, point) = shortest_digits(value.abs());
    let (digits, point) = round_half_expand(digits, point, max_fraction);
    let digit = |position: isize| {
        usize::try_from(position).ok().and_then(|position| digits.get(position)).map_or('0', |digit| char::from(*digit))
    };
    let point = point as isize;
    let whole = point.max(1);
    let mut out = String::with_capacity(whole as usize * 4 / 3 + max_fraction + 3);
    out.push_str(sign);
    for index in 0..whole {
        if index > 0 && (whole - index) % 3 == 0 {
            out.push(',');
        }
        out.push(digit(if point > 0 { index } else { -1 }));
    }
    let fraction = (digits.len() as isize - point).max(min_fraction as isize);
    if fraction > 0 {
        out.push('.');
        out.extend((0..fraction).map(|index| digit(point + index)));
    }
    out
}

/// Significant decimal digits without leading or trailing zeros, and the position of the decimal point.
fn shortest_digits(value: f64) -> (Vec<u8>, i32) {
    let mut buffer = ryu_js::Buffer::new();
    let text = buffer.format_finite(value);
    let (mantissa, exponent) = text.split_once('e').unwrap_or((text, "0"));
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let point = whole.len() as i32 + exponent.parse::<i32>().unwrap_or(0);
    let mut digits: Vec<u8> = whole.bytes().chain(fraction.bytes()).collect();
    let leading = digits.iter().take_while(|digit| **digit == b'0').count();
    digits.drain(..leading);
    while digits.last() == Some(&b'0') {
        digits.pop();
    }
    (digits, point - leading as i32)
}

fn round_half_expand(mut digits: Vec<u8>, mut point: i32, max_fraction: usize) -> (Vec<u8>, i32) {
    let keep = point + max_fraction as i32;
    if keep < digits.len() as i32 {
        let round_up = usize::try_from(keep).is_ok_and(|keep| digits[keep] >= b'5');
        digits.truncate(keep.max(0) as usize);
        if round_up {
            while digits.last() == Some(&b'9') {
                digits.pop();
            }
            match digits.last_mut() {
                Some(last) => *last += 1,
                None => {
                    digits.push(b'1');
                    point += 1;
                }
            }
        }
        while digits.last() == Some(&b'0') {
            digits.pop();
        }
    }
    if digits.is_empty() { (digits, 0) } else { (digits, point) }
}
