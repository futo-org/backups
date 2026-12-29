use component::{Error, Result};
use js_compat::{JsValue, trim};

const PLAIN_DIGITS: i64 = 30;
const MAX_EXPONENT: i64 = 1_000_000;

/// The SDK turns the decimal strings of a response into `Decimal` objects, which read as their canonical form.
pub fn decimal(value: &JsValue) -> Result<JsValue> {
    let JsValue::String(text) = value else { return Ok(value.clone()) };
    let expected = "Failed to coerce decimal_string value: expected a decimal string";
    canonical(text).map(JsValue::from).ok_or_else(|| Error::plain(format!("{expected}, got '{text}'")))
}

/// `String(Decimal.from(text))`
fn canonical(text: &str) -> Option<String> {
    let text = trim(text);
    let (sign, unsigned) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text.strip_prefix('+').unwrap_or(text)),
    };
    let (number, scale) = match unsigned.split_once(['e', 'E']) {
        Some((number, scale)) => (number, parse_scale(scale)?),
        None => (unsigned, 0),
    };
    let (integer, fraction) = match number.split_once('.') {
        Some((integer, fraction)) if is_digits(fraction) => (integer, fraction),
        Some(_) => return None,
        None => (number, ""),
    };
    let exponent = scale - fraction.len() as i64;
    if !is_digits(integer) || exponent < -MAX_EXPONENT {
        return None;
    }
    let digits = format!("{integer}{fraction}");
    let digits = digits.trim_start_matches('0');
    let coefficient = digits.trim_end_matches('0');
    if coefficient.is_empty() {
        return Some("0".to_owned());
    }
    let exponent = exponent + (digits.len() - coefficient.len()) as i64;
    Some(format!("{sign}{}", unsigned_text(coefficient, exponent)))
}

fn is_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn parse_scale(text: &str) -> Option<i64> {
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    let scale = is_digits(digits).then(|| text.parse::<i64>().ok()).flatten()?;
    (scale.abs() <= MAX_EXPONENT).then_some(scale)
}

fn unsigned_text(coefficient: &str, exponent: i64) -> String {
    let length = coefficient.len() as i64;
    let point = length + exponent;
    if exponent < 0 && point > 0 {
        let (integer, fraction) = coefficient.split_at(point as usize);
        return format!("{integer}.{fraction}");
    }
    if exponent < 0 && -point <= PLAIN_DIGITS {
        return format!("0.{}{coefficient}", "0".repeat(-point as usize));
    }
    if exponent >= 0 && point <= PLAIN_DIGITS {
        return format!("{coefficient}{}", "0".repeat(exponent as usize));
    }
    let plus = if exponent < 0 { "" } else { "+" };
    match coefficient.split_at(1) {
        (first, "") => format!("{first}E{plus}{exponent}"),
        (first, rest) => format!("{first}.{rest}E{plus}{}", point - 1),
    }
}

#[cfg(test)]
mod tests {
    use super::canonical;

    #[test]
    fn writes_decimals_as_the_sdk_does() {
        let cases = [
            ("700", "700"),
            (" 00.5000 ", "0.5"),
            ("-0.0", "0"),
            ("+12.30", "12.3"),
            ("1.5e3", "1500"),
            ("1e30", "1E+30"),
            ("1e29", "100000000000000000000000000000"),
            ("1234567890123456789012345678901", "1.234567890123456789012345678901E+30"),
            ("12e-31", "0.0000000000000000000000000000012"),
            ("1e-31", "0.0000000000000000000000000000001"),
            ("1e-32", "1E-32"),
            ("-1.25e-40", "-1.25E-40"),
        ];
        for (text, expected) in cases {
            assert_eq!(canonical(text).as_deref(), Some(expected), "{text}");
        }
        for text in ["", "1.", ".5", "1e", "0x1", "1 2", "1e1000001", "NaN"] {
            assert_eq!(canonical(text), None, "{text}");
        }
    }
}
