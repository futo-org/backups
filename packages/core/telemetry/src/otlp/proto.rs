use js_compat::{JsObject, JsValue};

const VARINT: u32 = 0;
const FIXED64: u32 = 1;
const LENGTH_DELIMITED: u32 = 2;

#[derive(Default)]
pub(crate) struct Writer(Vec<u8>);

impl Writer {
    pub(crate) fn into_bytes(self) -> Vec<u8> {
        self.0
    }

    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }

    fn varint(&mut self, mut value: u64) {
        while value >= 0x80 {
            self.0.push(value as u8 | 0x80);
            value >>= 7;
        }
        self.0.push(value as u8);
    }

    fn tag(&mut self, field: u32, wire_type: u32) {
        self.varint(u64::from(field << 3 | wire_type));
    }

    pub(crate) fn uint(&mut self, field: u32, value: u64) {
        self.tag(field, VARINT);
        self.varint(value);
    }

    pub(crate) fn fixed64(&mut self, field: u32, value: u64) {
        self.tag(field, FIXED64);
        self.0.extend_from_slice(&value.to_le_bytes());
    }

    pub(crate) fn double(&mut self, field: u32, value: f64) {
        self.fixed64(field, value.to_bits());
    }

    pub(crate) fn bytes(&mut self, field: u32, value: &[u8]) {
        self.tag(field, LENGTH_DELIMITED);
        self.varint(value.len() as u64);
        self.raw(value);
    }

    pub(crate) fn string(&mut self, field: u32, value: &str) {
        self.bytes(field, value.as_bytes());
    }

    pub(crate) fn raw(&mut self, value: &[u8]) {
        self.0.extend_from_slice(value);
    }

    pub(crate) fn packed_fixed64(&mut self, field: u32, values: impl Iterator<Item = u64>) {
        self.message(field, |writer| {
            for value in values {
                writer.raw(&value.to_le_bytes());
            }
        });
    }

    pub(crate) fn message(&mut self, field: u32, write: impl FnOnce(&mut Self)) {
        self.tag(field, LENGTH_DELIMITED);
        let start = self.0.len();
        self.0.push(0);
        write(self);
        let length = self.0.len() - start - 1;
        if length < 0x80 {
            self.0[start] = length as u8;
            return;
        }
        let mut prefix = Self::default();
        prefix.varint(length as u64);
        self.0.splice(start..=start, prefix.0);
    }

    pub(crate) fn key_value(&mut self, field: u32, key: &str, value: &JsValue, limit: Option<usize>) {
        self.message(field, |writer| {
            writer.string(1, key);
            writer.message(2, |writer| writer.any_value(value, limit));
        });
    }

    pub(crate) fn any_value(&mut self, value: &JsValue, limit: Option<usize>) {
        match value {
            JsValue::Undefined | JsValue::Null => {}
            JsValue::String(value) => self.string(1, truncate(value, limit)),
            JsValue::Date(value) => self.string(1, truncate(&value.to_iso_string(), limit)),
            JsValue::Bool(value) => self.uint(2, u64::from(*value)),
            JsValue::Number(value) if !value.is_finite() => {}
            JsValue::Number(value) if value.fract() == 0.0 => self.uint(3, int64_bits(*value)),
            JsValue::Number(value) => self.double(4, *value),
            JsValue::Array(values) => self.message(5, |writer| {
                for value in values {
                    writer.message(1, |writer| writer.any_value(value, limit));
                }
            }),
            JsValue::Object(object) => self.message(6, |writer| writer.entries(1, object, limit)),
        }
    }

    fn entries(&mut self, field: u32, object: &JsObject, limit: Option<usize>) {
        for (key, value) in object.iter().filter(|(_, value)| !value.is_undefined()) {
            self.key_value(field, key, value, limit);
        }
    }
}

pub(crate) fn int64_bits(value: f64) -> u64 {
    const RANGE: f64 = 18_446_744_073_709_551_616.0;
    let magnitude = (value.abs() % RANGE) as u64;
    if value < 0.0 { magnitude.wrapping_neg() } else { magnitude }
}

fn truncate(value: &str, limit: Option<usize>) -> &str {
    let Some(limit) = limit.filter(|limit| value.len() > *limit) else { return value };
    let mut units = 0;
    let end = value.char_indices().find(|(_, character)| {
        units += character.len_utf16();
        units > limit
    });
    end.map_or(value, |(index, _)| &value[..index])
}
