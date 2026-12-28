use std::fmt::Write;

use js_compat::{JsDate, JsValue, Zone, json_parse, parse_date};
use tokio_postgres::types::{FromSql, Kind, Type};

const POSTGRES_EPOCH_MICROS: i64 = 946_684_800_000_000;
const POSTGRES_EPOCH_DAYS: i64 = 10_957;
const MS_PER_DAY: i64 = 86_400_000;
const LAST_JS_MILLIS: i64 = 8_640_000_000_000_000;
const YEAR_1: i64 = -62_135_596_800_000;
const YEAR_100: i64 = -59_011_459_200_000;

/// `JsDate` cannot hold an invalid date. A NaN has the same JSON form and the same numeric value.
const INVALID_DATE: JsValue = JsValue::Number(f64::NAN);

pub struct Raw<'a>(pub Option<&'a [u8]>);

impl<'a> FromSql<'a> for Raw<'a> {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(Self(Some(raw)))
    }

    fn from_sql_null(_: &Type) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(Self(None))
    }

    fn accepts(_: &Type) -> bool {
        true
    }
}

pub enum Codec {
    Bool,
    Int2,
    Int4,
    Int8,
    Oid,
    Float4,
    Float8,
    Numeric,
    Text,
    Uuid,
    Json,
    Jsonb,
    Date,
    Timestamp,
    Array(Box<Codec>),
}

impl Codec {
    pub fn for_type(kind: &Type) -> Option<Self> {
        Some(match *kind {
            Type::BOOL => Self::Bool,
            Type::INT2 => Self::Int2,
            Type::INT4 => Self::Int4,
            Type::INT8 => Self::Int8,
            Type::OID => Self::Oid,
            Type::FLOAT4 => Self::Float4,
            Type::FLOAT8 => Self::Float8,
            Type::NUMERIC => Self::Numeric,
            Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::CHAR | Type::UNKNOWN | Type::VOID => {
                Self::Text
            }
            Type::UUID => Self::Uuid,
            Type::JSON => Self::Json,
            Type::JSONB => Self::Jsonb,
            Type::DATE => Self::Date,
            Type::TIMESTAMP | Type::TIMESTAMPTZ => Self::Timestamp,
            _ => match kind.kind() {
                Kind::Enum(_) => Self::Text,
                Kind::Array(element) => Self::Array(Box::new(Self::for_type(element)?)),
                _ => return None,
            },
        })
    }

    pub fn decode(&self, raw: &[u8]) -> Option<JsValue> {
        Some(match self {
            Self::Bool => JsValue::Bool(*raw.first()? != 0),
            Self::Int2 => JsValue::Number(i16::from_be_bytes(raw.try_into().ok()?).into()),
            Self::Int4 => JsValue::Number(i32::from_be_bytes(raw.try_into().ok()?).into()),
            Self::Int8 => JsValue::String(i64::from_be_bytes(raw.try_into().ok()?).to_string()),
            Self::Oid => JsValue::Number(u32::from_be_bytes(raw.try_into().ok()?).into()),
            Self::Float4 => JsValue::Number(widen(f32::from_be_bytes(raw.try_into().ok()?))),
            Self::Float8 => JsValue::Number(f64::from_be_bytes(raw.try_into().ok()?)),
            Self::Numeric => JsValue::String(numeric(raw)?),
            Self::Text => JsValue::String(std::str::from_utf8(raw).ok()?.trim_end_matches('\0').to_owned()),
            Self::Uuid => JsValue::String(uuid(raw.try_into().ok()?)),
            Self::Json => json_parse(std::str::from_utf8(raw).ok()?).ok()?,
            Self::Jsonb => json_parse(std::str::from_utf8(raw.strip_prefix(&[1])?).ok()?).ok()?,
            Self::Date => date(i32::from_be_bytes(raw.try_into().ok()?)),
            Self::Timestamp => timestamp(i64::from_be_bytes(raw.try_into().ok()?)),
            Self::Array(element) => element.array(raw)?,
        })
    }

    fn array(&self, raw: &[u8]) -> Option<JsValue> {
        let mut reader = Reader(raw);
        let dimensions = reader.int()?;
        reader.take(8)?;
        let mut lengths = Vec::new();
        for _ in 0..dimensions {
            lengths.push(reader.int()?);
            reader.int()?;
        }
        if lengths.is_empty() { Some(JsValue::Array(Vec::new())) } else { self.dimension(&mut reader, &lengths) }
    }

    fn dimension(&self, reader: &mut Reader<'_>, lengths: &[i32]) -> Option<JsValue> {
        let Some((length, nested)) = lengths.split_first() else {
            return match reader.int()? {
                -1 => self.null_element(),
                length => self.decode(reader.take(length.try_into().ok()?)?),
            };
        };
        (0..*length).map(|_| self.dimension(reader, nested)).collect::<Option<Vec<_>>>().map(JsValue::Array)
    }

    /// postgres.js hands the bare word `NULL` to the element parser instead of recognising it.
    fn null_element(&self) -> Option<JsValue> {
        Some(match self {
            Self::Bool => JsValue::Bool(false),
            Self::Int2 | Self::Int4 | Self::Oid | Self::Float4 | Self::Float8 => JsValue::Number(f64::NAN),
            Self::Date | Self::Timestamp => INVALID_DATE,
            Self::Json | Self::Jsonb | Self::Array(_) => return None,
            Self::Int8 | Self::Numeric | Self::Text | Self::Uuid => JsValue::from("NULL"),
        })
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, length: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(length)?;
        self.0 = rest;
        Some(taken)
    }

    fn int(&mut self) -> Option<i32> {
        Some(i32::from_be_bytes(self.take(4)?.try_into().ok()?))
    }

    fn short(&mut self) -> Option<i16> {
        Some(i16::from_be_bytes(self.take(2)?.try_into().ok()?))
    }
}

fn widen(value: f32) -> f64 {
    if value.is_finite() { value.to_string().parse().unwrap_or(f64::NAN) } else { value.into() }
}

fn uuid(raw: [u8; 16]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(36);
    for (index, byte) in raw.into_iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            text.push('-');
        }
        text.push(char::from(HEX[usize::from(byte >> 4)]));
        text.push(char::from(HEX[usize::from(byte & 15)]));
    }
    text
}

fn numeric(raw: &[u8]) -> Option<String> {
    let mut reader = Reader(raw);
    let count = reader.short()?;
    let weight = reader.short()?;
    let sign = reader.short()?.cast_unsigned();
    let scale = usize::from(reader.short()?.cast_unsigned());
    match sign {
        0xC000 => return Some("NaN".to_owned()),
        0xD000 => return Some("Infinity".to_owned()),
        0xF000 => return Some("-Infinity".to_owned()),
        _ => {}
    }

    let digits = (0..count).map(|_| reader.short()).collect::<Option<Vec<_>>>()?;
    let digit =
        |position: i16| usize::try_from(position).ok().and_then(|index| digits.get(index)).copied().unwrap_or(0);

    let mut text = String::new();
    if sign == 0x4000 {
        text.push('-');
    }
    let _ = write!(text, "{}", if weight < 0 { 0 } else { digit(0) });
    for position in 1..=weight {
        let _ = write!(text, "{:04}", digit(position));
    }
    if scale > 0 {
        text.push('.');
        let end = text.len() + scale;
        let mut position = weight + 1;
        while text.len() < end {
            let _ = write!(text, "{:04}", digit(position));
            position += 1;
        }
        text.truncate(end);
    }
    Some(text)
}

fn date(days: i32) -> JsValue {
    match (i64::from(days) + POSTGRES_EPOCH_DAYS) * MS_PER_DAY {
        millis @ YEAR_1..=LAST_JS_MILLIS => JsDate(millis).into(),
        _ => INVALID_DATE,
    }
}

/// `new Date(text)` takes the first number of the space separated form for a month, a day or a two digit year when it is
/// below 100, and rejects the `BC` suffix.
fn timestamp(micros: i64) -> JsValue {
    let Some(micros) = micros.checked_add(POSTGRES_EPOCH_MICROS) else {
        return INVALID_DATE;
    };
    match micros.div_euclid(1000) {
        millis @ YEAR_1..YEAR_100 => {
            let text = JsDate(millis).to_iso_string().replace('T', " ").replace('Z', "+00");
            parse_date(&text, &Zone::utc()).map_or(INVALID_DATE, JsValue::from)
        }
        millis @ YEAR_100..=LAST_JS_MILLIS => JsDate(millis).into(),
        _ => INVALID_DATE,
    }
}
