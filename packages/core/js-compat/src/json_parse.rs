use std::borrow::Cow;

use crate::utf16::{len, offset, substring};
use crate::{JsError, JsObject, JsValue};

/// Containers nested deeper than this parse as empty ones, so that recursive code over the result cannot
/// exhaust the stack.
pub const MAX_DEPTH: usize = 1024;

/// `JSON.parse(text)`, with V8's error messages.
pub fn json_parse(text: &str) -> Result<JsValue, JsError> {
    Parser { text, bytes: text.as_bytes(), at: 0 }.document()
}

/// `body-parser` in strict mode, after decoding and removal of the byte order mark: an empty body is `{}`, and only an object or an array may be at the top.
pub fn json_parse_body(text: &str) -> Result<JsValue, JsError> {
    if text.is_empty() {
        return Ok(JsObject::new().into());
    }
    let start = text.find(|character| !matches!(character, ' ' | '\t' | '\n' | '\r'));
    if start.is_some_and(|start| matches!(text.as_bytes()[start], b'{' | b'[')) {
        return json_parse(text);
    }
    let parser = Parser { text, bytes: text.as_bytes(), at: start.unwrap_or(text.len()) };
    Err(if start.is_some() { parser.unexpected_character() } else { parser.unexpected_token() })
}

enum Container {
    Array(Vec<JsValue>),
    Object(JsObject, String),
}

struct Parser<'a> {
    text: &'a str,
    bytes: &'a [u8],
    at: usize,
}

impl Parser<'_> {
    fn document(mut self) -> Result<JsValue, JsError> {
        let mut open: Vec<Container> = Vec::new();
        loop {
            let mut value = match self.peek() {
                Some(b'{') => {
                    self.at += 1;
                    if self.peek() == Some(b'}') {
                        self.at += 1;
                        JsObject::new().into()
                    } else {
                        let key = self.key("Expected property name or '}' in JSON")?;
                        open.push(Container::Object(JsObject::new(), key));
                        continue;
                    }
                }
                Some(b'[') => {
                    self.at += 1;
                    if self.peek() == Some(b']') {
                        self.at += 1;
                        JsValue::Array(Vec::new())
                    } else {
                        open.push(Container::Array(Vec::new()));
                        continue;
                    }
                }
                _ => self.scalar()?,
            };
            loop {
                let depth = open.len();
                let Some(container) = open.last_mut() else {
                    return match self.peek() {
                        None => Ok(value),
                        Some(_) => Err(self.positioned("Unexpected non-whitespace character after JSON")),
                    };
                };
                match container {
                    Container::Array(values) => {
                        values.push(value);
                        match self.peek() {
                            Some(b',') => {
                                self.at += 1;
                                break;
                            }
                            Some(b']') => {
                                self.at += 1;
                                value = JsValue::Array(bounded(depth, std::mem::take(values)));
                            }
                            _ => return Err(self.positioned("Expected ',' or ']' after array element in JSON")),
                        }
                    }
                    Container::Object(object, key) => {
                        object.insert(std::mem::take(key), value);
                        match self.peek() {
                            Some(b',') => {
                                self.at += 1;
                                *key = self.key("Expected double-quoted property name in JSON")?;
                                break;
                            }
                            Some(b'}') => {
                                self.at += 1;
                                value = JsValue::Object(bounded(depth, std::mem::take(object)));
                            }
                            _ => return Err(self.positioned("Expected ',' or '}' after property value in JSON")),
                        }
                    }
                }
                open.pop();
            }
        }
    }

    fn peek(&mut self) -> Option<u8> {
        while let Some(byte) = self.bytes.get(self.at) {
            match byte {
                b' ' | b'\t' | b'\n' | b'\r' => self.at += 1,
                byte => return Some(*byte),
            }
        }
        None
    }

    fn key(&mut self, missing: &str) -> Result<String, JsError> {
        if self.peek() != Some(b'"') {
            return Err(self.positioned(missing));
        }
        let key = self.string()?;
        if self.peek() != Some(b':') {
            return Err(self.positioned("Expected ':' after property name in JSON"));
        }
        self.at += 1;
        Ok(key)
    }

    fn scalar(&mut self) -> Result<JsValue, JsError> {
        match self.bytes.get(self.at) {
            Some(b'"') => self.string().map(JsValue::String),
            Some(b'-' | b'0'..=b'9') => self.number().map(JsValue::Number),
            Some(b't') => self.literal("true", JsValue::Bool(true)),
            Some(b'f') => self.literal("false", JsValue::Bool(false)),
            Some(b'n') => self.literal("null", JsValue::Null),
            _ => Err(self.unexpected_token()),
        }
    }

    fn literal(&mut self, literal: &str, value: JsValue) -> Result<JsValue, JsError> {
        let matching =
            self.bytes[self.at..].iter().zip(literal.bytes()).take_while(|(left, right)| *left == right).count();
        self.at += matching;
        if matching == literal.len() { Ok(value) } else { Err(self.unexpected_token()) }
    }

    fn digits(&mut self) -> usize {
        let start = self.at;
        while self.bytes.get(self.at).is_some_and(u8::is_ascii_digit) {
            self.at += 1;
        }
        self.at - start
    }

    fn number(&mut self) -> Result<f64, JsError> {
        let start = self.at;
        if self.bytes[self.at] == b'-' {
            self.at += 1;
            if !self.bytes.get(self.at).is_some_and(u8::is_ascii_digit) {
                return Err(self.positioned("No number after minus sign in JSON"));
            }
        }
        if self.bytes[self.at] == b'0' {
            self.at += 1;
            if self.bytes.get(self.at).is_some_and(u8::is_ascii_digit) {
                return Err(self.positioned("Unexpected number in JSON"));
            }
        } else {
            self.digits();
        }
        if self.bytes.get(self.at) == Some(&b'.') {
            self.at += 1;
            if self.digits() == 0 {
                return Err(self.positioned("Unterminated fractional number in JSON"));
            }
        }
        if matches!(self.bytes.get(self.at), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.bytes.get(self.at), Some(b'+' | b'-')) {
                self.at += 1;
            }
            if self.digits() == 0 {
                return Err(self.positioned("Exponent part is missing a number in JSON"));
            }
        }
        Ok(self.text[start..self.at].parse().unwrap_or(f64::NAN))
    }

    fn string(&mut self) -> Result<String, JsError> {
        self.at += 1;
        let mut out = String::new();
        loop {
            let start = self.at;
            while self.bytes.get(self.at).is_some_and(|byte| !matches!(byte, b'"' | b'\\' | 0..0x20)) {
                self.at += 1;
            }
            out.push_str(&self.text[start..self.at]);
            match self.bytes.get(self.at) {
                None => return Err(self.positioned("Unterminated string in JSON")),
                Some(b'"') => {
                    self.at += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.at += 1;
                    out.push(self.escape()?);
                }
                Some(_) => return Err(self.positioned("Bad control character in string literal in JSON")),
            }
        }
    }

    fn escape(&mut self) -> Result<char, JsError> {
        let character = match self.bytes.get(self.at) {
            Some(byte @ (b'"' | b'\\' | b'/')) => char::from(*byte),
            Some(b'b') => '\u{8}',
            Some(b'f') => '\u{c}',
            Some(b'n') => '\n',
            Some(b'r') => '\r',
            Some(b't') => '\t',
            Some(b'u') => {
                self.at += 1;
                return self.unicode_escape();
            }
            Some(0..0x80 | 0xc2 | 0xc3) => return Err(self.positioned("Bad escaped character in JSON")),
            Some(_) => return Err(self.unexpected_character()),
            None => return Err(self.unexpected_token()),
        };
        self.at += 1;
        Ok(character)
    }

    fn unicode_escape(&mut self) -> Result<char, JsError> {
        let unit = self.code_unit()?;
        if (0xd800..0xdc00).contains(&unit) && self.bytes[self.at..].starts_with(b"\\u") {
            let after_first = self.at;
            self.at += 2;
            let low = self.code_unit()?;
            if (0xdc00..0xe000).contains(&low) {
                let code = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
                return Ok(char::from_u32(code).unwrap_or(char::REPLACEMENT_CHARACTER));
            }
            self.at = after_first;
        }
        Ok(char::from_u32(unit).unwrap_or(char::REPLACEMENT_CHARACTER))
    }

    fn code_unit(&mut self) -> Result<u32, JsError> {
        let mut unit = 0;
        for _ in 0..4 {
            match self.bytes.get(self.at).map(|byte| char::from(*byte).to_digit(16)) {
                Some(Some(digit)) => unit = unit << 4 | digit,
                _ => return Err(self.positioned("Bad Unicode escape in JSON")),
            }
            self.at += 1;
        }
        Ok(unit)
    }

    fn positioned(&self, message: &str) -> JsError {
        let mut line = 1;
        let mut line_start = 0;
        for index in 0..self.at {
            match self.bytes[index] {
                b'\r' if index + 1 < self.at && self.bytes[index + 1] == b'\n' => {}
                b'\r' | b'\n' => {
                    line += 1;
                    line_start = index + 1;
                }
                _ => {}
            }
        }
        let position = offset(self.text, self.at);
        let column = len(&self.text[line_start..self.at]) + 1;
        JsError::syntax(format!("{message} at position {position} (line {line} column {column})"))
    }

    fn unexpected_token(&self) -> JsError {
        match self.bytes.get(self.at) {
            None => JsError::syntax("Unexpected end of JSON input"),
            Some(b'-' | b'0'..=b'9') => self.positioned("Unexpected number in JSON"),
            Some(b'"') => self.positioned("Unexpected string in JSON"),
            Some(_) if matches!(self.text, "NaN" | "Infinity" | "undefined" | "[object Object]") => {
                JsError::syntax(format!("\"{}\" is not valid JSON", self.text))
            }
            Some(_) => self.unexpected_character(),
        }
    }

    fn unexpected_character(&self) -> JsError {
        const CONTEXT: usize = 10;
        let position = offset(self.text, self.at);
        let length = len(self.text);
        let token = substring(self.text, position, position + 1);
        let (before, excerpt, after) = if length <= CONTEXT * 2 {
            ("", Cow::Borrowed(self.text), "")
        } else if position < CONTEXT {
            ("", substring(self.text, 0, position + CONTEXT), "...")
        } else if position >= length - CONTEXT {
            ("...", substring(self.text, position - CONTEXT, length), "")
        } else {
            ("...", substring(self.text, position - CONTEXT, position + CONTEXT), "...")
        };
        JsError::syntax(format!("Unexpected token '{token}', {before}\"{excerpt}\"{after} is not valid JSON"))
    }
}

fn bounded<T: Default>(depth: usize, container: T) -> T {
    if depth > MAX_DEPTH { T::default() } else { container }
}
