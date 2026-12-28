use crate::utf16::{trim, trim_start};

pub fn number_to_string(value: f64) -> String {
    ryu_js::Buffer::new().format(value).to_owned()
}

pub(crate) fn write_number(out: &mut String, value: f64) {
    out.push_str(ryu_js::Buffer::new().format(value));
}

pub fn to_fixed(value: f64, digits: u8) -> String {
    ryu_js::Buffer::new().format_to_fixed(value, digits).to_owned()
}

pub fn round(value: f64) -> f64 {
    let floor = value.floor();
    (if value - floor >= 0.5 { floor + 1.0 } else { floor }).copysign(value)
}

pub fn to_number(text: &str) -> f64 {
    let text = trim(text);
    if text.is_empty() {
        return 0.0;
    }
    let bits = match text.as_bytes() {
        [b'0', b'x' | b'X', ..] => 4,
        [b'0', b'o' | b'O', ..] => 3,
        [b'0', b'b' | b'B', ..] => 1,
        _ => {
            return match decimal_prefix(text) {
                Some((length, value)) if length == text.len() => value,
                _ => f64::NAN,
            };
        }
    };
    match power_of_two_prefix(&text[2..], bits) {
        Some((length, value)) if length + 2 == text.len() => value,
        _ => f64::NAN,
    }
}

pub fn parse_float(text: &str) -> f64 {
    decimal_prefix(trim_start(text)).map_or(f64::NAN, |(_, value)| value)
}

pub fn parse_int(text: &str) -> f64 {
    let (sign, digits) = split_sign(trim_start(text));
    match digits.as_bytes() {
        [b'0', b'x' | b'X', ..] => power_of_two_prefix(&digits[2..], 4).map_or(f64::NAN, |(_, value)| sign * value),
        _ => sign * leading_integer(digits),
    }
}

pub fn parse_int_decimal(text: &str) -> f64 {
    let (sign, digits) = split_sign(trim_start(text));
    sign * leading_integer(digits)
}

fn split_sign(text: &str) -> (f64, &str) {
    match text.as_bytes().first() {
        Some(b'-') => (-1.0, &text[1..]),
        Some(b'+') => (1.0, &text[1..]),
        _ => (1.0, text),
    }
}

fn digits(bytes: &[u8]) -> usize {
    bytes.iter().take_while(|byte| byte.is_ascii_digit()).count()
}

fn leading_integer(text: &str) -> f64 {
    text[..digits(text.as_bytes())].parse().unwrap_or(f64::NAN)
}

fn decimal_prefix(text: &str) -> Option<(usize, f64)> {
    let bytes = text.as_bytes();
    let sign = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    if text[sign..].starts_with("Infinity") {
        let value = if bytes[0] == b'-' { f64::NEG_INFINITY } else { f64::INFINITY };
        return Some((sign + 8, value));
    }
    let whole = digits(&bytes[sign..]);
    let mut end = sign + whole;
    let mut fraction = 0;
    if bytes.get(end) == Some(&b'.') {
        fraction = digits(&bytes[end + 1..]);
        end += usize::from(whole + fraction > 0) + fraction;
    }
    if whole + fraction == 0 {
        return None;
    }
    end += exponent(&bytes[end..]);
    Some((end, text[..end].parse().ok()?))
}

fn exponent(bytes: &[u8]) -> usize {
    if !matches!(bytes.first(), Some(b'e' | b'E')) {
        return 0;
    }
    let start = 1 + usize::from(matches!(bytes.get(1), Some(b'+' | b'-')));
    match digits(&bytes[start..]) {
        0 => 0,
        length => start + length,
    }
}

fn power_of_two_prefix(text: &str, bits: u32) -> Option<(usize, f64)> {
    let mut length = 0;
    let mut mantissa = 0u64;
    let mut dropped = 0i32;
    for digit in text.chars().map_while(|character| character.to_digit(1 << bits)) {
        length += 1;
        if mantissa >> 60 == 0 {
            mantissa = mantissa << bits | u64::from(digit);
        } else {
            mantissa |= u64::from(digit != 0);
            dropped = dropped.saturating_add(bits as i32);
        }
    }
    (length > 0).then(|| (length, mantissa as f64 * 2f64.powi(dropped)))
}

const TWO_POW_54: f64 = 18_014_398_509_481_984.0;

fn high_word(value: f64) -> i32 {
    (value.to_bits() >> 32) as i32
}

fn with_high_word(value: f64, high: i32) -> f64 {
    f64::from_bits(u64::from(high as u32) << 32 | value.to_bits() & 0xffff_ffff)
}

#[allow(clippy::excessive_precision, clippy::many_single_char_names)]
fn ln(mut x: f64) -> f64 {
    const LN2_HI: f64 = 6.931_471_803_691_238_164_90e-1;
    const LN2_LO: f64 = 1.908_214_929_270_587_700_02e-10;
    const LG1: f64 = 6.666_666_666_666_735_130e-1;
    const LG2: f64 = 3.999_999_999_940_941_908e-1;
    const LG3: f64 = 2.857_142_874_366_239_149e-1;
    const LG4: f64 = 2.222_219_843_214_978_396e-1;
    const LG5: f64 = 1.818_357_216_161_805_012e-1;
    const LG6: f64 = 1.531_383_769_920_937_332e-1;
    const LG7: f64 = 1.479_819_860_511_658_591e-1;

    if x == 0.0 {
        return f64::NEG_INFINITY;
    }
    if x < 0.0 || x.is_nan() {
        return f64::NAN;
    }
    if x.is_infinite() {
        return x;
    }
    let mut k = 0;
    if high_word(x) < 0x0010_0000 {
        k -= 54;
        x *= TWO_POW_54;
    }
    let mut hx = high_word(x);
    k += (hx >> 20) - 1023;
    hx &= 0x000f_ffff;
    let mut i = (hx + 0x95f64) & 0x10_0000;
    x = with_high_word(x, hx | (i ^ 0x3ff0_0000));
    k += i >> 20;
    let f = x - 1.0;
    let dk = f64::from(k);
    if 0x000f_ffff & (2 + hx) < 3 {
        if f == 0.0 {
            return if k == 0 { 0.0 } else { dk * LN2_HI + dk * LN2_LO };
        }
        let r = f * f * (0.5 - 0.333_333_333_333_333_33 * f);
        return if k == 0 { f - r } else { dk * LN2_HI - ((r - dk * LN2_LO) - f) };
    }
    let s = f / (2.0 + f);
    let z = s * s;
    i = hx - 0x6147a;
    let w = z * z;
    let j = 0x6b851 - hx;
    let t1 = w * (LG2 + w * (LG4 + w * LG6));
    let t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
    i |= j;
    let r = t2 + t1;
    if i > 0 {
        let half = 0.5 * f * f;
        return if k == 0 {
            f - (half - s * (half + r))
        } else {
            dk * LN2_HI - ((half - (s * (half + r) + dk * LN2_LO)) - f)
        };
    }
    if k == 0 { f - s * (f - r) } else { dk * LN2_HI - ((s * (f - r) - dk * LN2_LO) - f) }
}

/// `Math.log10` as V8 computes it on x86-64. On arm64 V8 fuses multiplications, which can change the last bit.
#[allow(clippy::approx_constant, clippy::excessive_precision)]
pub fn log10(mut x: f64) -> f64 {
    const IVLN10: f64 = 4.342_944_819_032_518_166_68e-1;
    const LOG10_2_HI: f64 = 3.010_299_956_636_117_713_06e-1;
    const LOG10_2_LO: f64 = 3.694_239_077_158_930_786_16e-13;

    if x == 0.0 {
        return f64::NEG_INFINITY;
    }
    if x < 0.0 || x.is_nan() {
        return f64::NAN;
    }
    if x.is_infinite() || x == 1.0 {
        return if x == 1.0 { 0.0 } else { x };
    }
    let mut k = 0;
    if high_word(x) < 0x0010_0000 {
        k -= 54;
        x *= TWO_POW_54;
    }
    let hx = high_word(x);
    k += (hx >> 20) - 1023;
    let i = i32::from(k < 0);
    x = with_high_word(x, (hx & 0x000f_ffff) | ((0x3ff - i) << 20));
    let y = f64::from(k + i);
    let z = y * LOG10_2_LO + IVLN10 * ln(x);
    z + y * LOG10_2_HI
}
