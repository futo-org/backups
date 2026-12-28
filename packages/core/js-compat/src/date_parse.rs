use crate::utf16;
use crate::{Civil, JsDate, Zone};

/// `Date.parse(text)` as V8 implements it: the ISO format first, then the lenient legacy one. `local` is the
/// time zone of the process, which applies to times without an offset.
pub fn parse_date(text: &str, local: &Zone) -> Option<JsDate> {
    let mut scanner = Scanner::new(text);
    let mut date = Composer::default();
    match date.iso(&mut scanner) {
        Iso::Invalid => return None,
        Iso::Unhandled(token) => date.legacy(&mut scanner, token)?,
    }
    date.finish(local)
}

fn is_white_space(character: char) -> bool {
    utf16::is_js_space(character) && !matches!(character, '\u{2028}' | '\u{2029}')
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Token {
    Number { value: i64, length: usize },
    Symbol(char),
    WhiteSpace,
    AmPm(i64),
    Month(i64),
    TimeSeparator,
    ZoneName { hours: i64, length: usize },
    Word,
    Unknown,
    End,
}

impl Token {
    fn fixed(self, digits: usize) -> Option<i64> {
        match self {
            Self::Number { value, length } if length == digits => Some(value),
            _ => None,
        }
    }

    fn sign(self) -> Option<i64> {
        match self {
            Self::Symbol('+') => Some(1),
            Self::Symbol('-') => Some(-1),
            _ => None,
        }
    }

    fn is_number(self) -> bool {
        matches!(self, Self::Number { .. })
    }

    fn is_z(self) -> bool {
        matches!(self, Self::ZoneName { length: 1, .. })
    }
}

struct Scanner<'a> {
    rest: &'a str,
    current: Token,
}

fn keyword(word: &str) -> Token {
    const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const ZONES: [(&str, i64); 12] = [
        ("ut", 0),
        ("utc", 0),
        ("z", 0),
        ("gmt", 0),
        ("cdt", -5),
        ("cst", -6),
        ("edt", -4),
        ("est", -5),
        ("mdt", -6),
        ("mst", -7),
        ("pdt", -7),
        ("pst", -8),
    ];
    let length = word.chars().map(char::len_utf16).sum();
    let mut prefix = [0; 3];
    for (slot, unit) in prefix.iter_mut().zip(word.encode_utf16()) {
        *slot = if (0x41..=0x5a).contains(&unit) { unit | 0x20 } else { unit };
    }
    let is = |name: &str| name.encode_utf16().chain([0, 0]).take(3).eq(prefix);
    if let Some(month) = MONTHS.iter().position(|month| is(month)) {
        return Token::Month(month as i64 + 1);
    }
    if length > 3 {
        return Token::Word;
    }
    if is("am") {
        return Token::AmPm(0);
    }
    if is("pm") {
        return Token::AmPm(12);
    }
    if is("t") {
        return Token::TimeSeparator;
    }
    match ZONES.iter().find(|(name, _)| is(name)) {
        Some((_, hours)) => Token::ZoneName { hours: *hours, length },
        None => Token::Word,
    }
}

fn read_number(digits: &str) -> i64 {
    const MAX_SIGNIFICANT_DIGITS: usize = 9;
    digits
        .trim_start_matches('0')
        .bytes()
        .take(MAX_SIGNIFICANT_DIGITS)
        .fold(0, |number, digit| number * 10 + i64::from(digit - b'0'))
}

impl<'a> Scanner<'a> {
    fn new(text: &'a str) -> Self {
        let mut scanner = Self { rest: text, current: Token::End };
        scanner.next();
        scanner
    }

    fn peek(&self) -> Token {
        self.current
    }

    fn next(&mut self) -> Token {
        let scanned = self.scan();
        std::mem::replace(&mut self.current, scanned)
    }

    fn skip_symbol(&mut self, symbol: char) -> bool {
        let skipped = self.current == Token::Symbol(symbol);
        if skipped {
            self.next();
        }
        skipped
    }

    fn take(&mut self, length: usize) -> &'a str {
        let (taken, rest) = self.rest.split_at(length);
        self.rest = rest;
        taken
    }

    fn take_while(&mut self, accept: impl Fn(char) -> bool) -> &'a str {
        self.take(self.rest.find(|character| !accept(character)).unwrap_or(self.rest.len()))
    }

    fn scan(&mut self) -> Token {
        let Some(character) = self.rest.chars().next() else {
            return Token::End;
        };
        if character.is_ascii_digit() {
            let digits = self.take_while(|character| character.is_ascii_digit());
            return Token::Number { value: read_number(digits), length: digits.len() };
        }
        if matches!(character, ':' | '-' | '+' | '.' | ')') {
            self.take(1);
            return Token::Symbol(character);
        }
        if character >= 'A' && !is_white_space(character) {
            return keyword(self.take_while(|character| character >= 'A' && !is_white_space(character)));
        }
        if is_white_space(character) {
            self.take(character.len_utf8());
            return Token::WhiteSpace;
        }
        if character == '(' {
            self.skip_parentheses();
        } else {
            self.take(character.len_utf8());
        }
        Token::Unknown
    }

    fn skip_parentheses(&mut self) {
        let mut balance = 0;
        let end = self.rest.char_indices().find(|(_, character)| {
            match character {
                '(' => balance += 1,
                ')' => balance -= 1,
                _ => {}
            }
            balance == 0 || *character == '\0'
        });
        self.take(end.map_or(self.rest.len(), |(index, character)| {
            index + if character == '\0' { 0 } else { character.len_utf8() }
        }));
    }
}

fn milliseconds(value: i64, length: usize) -> i64 {
    match length {
        1 => value * 100,
        2 => value * 10,
        3 => value,
        length => value / 10i64.pow(length.min(9) as u32 - 3),
    }
}

enum Iso {
    Invalid,
    Unhandled(Token),
}

#[derive(Default)]
struct Composer {
    day: Vec<i64>,
    named_month: Option<i64>,
    is_iso: bool,
    time: Vec<i64>,
    hour_offset: Option<i64>,
    zone_sign: Option<i64>,
    zone_hour: Option<i64>,
    zone_minute: Option<i64>,
}

impl Composer {
    fn iso(&mut self, scanner: &mut Scanner<'_>) -> Iso {
        let first = scanner.next();
        if let Some(sign) = first.sign() {
            let Some(year) = scanner.peek().fixed(6) else {
                return Iso::Unhandled(first);
            };
            scanner.next();
            if sign < 0 && year == 0 {
                return Iso::Unhandled(first);
            }
            self.day.push(sign * year);
        } else if let Some(year) = first.fixed(4) {
            self.day.push(year);
        } else {
            return Iso::Unhandled(first);
        }
        for limit in [12, 31] {
            if !scanner.skip_symbol('-') {
                break;
            }
            let token = scanner.next();
            match token.fixed(2) {
                Some(value) if (1..=limit).contains(&value) => self.day.push(value),
                _ => return Iso::Unhandled(token),
            }
        }
        if scanner.peek() == Token::TimeSeparator {
            scanner.next();
            if self.iso_time(scanner).is_none() {
                return Iso::Invalid;
            }
        } else if scanner.peek() != Token::End {
            return Iso::Unhandled(scanner.next());
        }
        if self.zone_hour.is_none() && self.time.is_empty() {
            self.set_zone(0);
        }
        self.is_iso = true;
        Iso::Unhandled(Token::End)
    }

    fn iso_time(&mut self, scanner: &mut Scanner<'_>) -> Option<()> {
        let hour = scanner.next().fixed(2).filter(|hour| *hour <= 24)?;
        let limit = |limit| if hour == 24 { 0 } else { limit };
        self.time.push(hour);
        if !scanner.skip_symbol(':') {
            return None;
        }
        self.time.push(scanner.next().fixed(2).filter(|minute| *minute <= limit(59))?);
        if scanner.skip_symbol(':') {
            self.time.push(scanner.next().fixed(2).filter(|second| *second <= limit(59))?);
            if scanner.skip_symbol('.') {
                let Token::Number { value, length } = scanner.next() else { return None };
                if hour == 24 && value > 0 {
                    return None;
                }
                self.time.push(milliseconds(value, length));
            }
        }
        if scanner.peek().is_z() {
            scanner.next();
            self.set_zone(0);
        } else if let Some(sign) = scanner.peek().sign() {
            scanner.next();
            self.zone_sign = Some(sign);
            let offset = scanner.next();
            let (hours, minutes) = match offset.fixed(4) {
                Some(offset) => (offset / 100, offset % 100),
                None => {
                    let hours = offset.fixed(2)?;
                    if !scanner.skip_symbol(':') {
                        return None;
                    }
                    (hours, scanner.next().fixed(2)?)
                }
            };
            if hours > 23 || minutes > 59 {
                return None;
            }
            (self.zone_hour, self.zone_minute) = (Some(hours), Some(minutes));
        }
        (scanner.peek() == Token::End).then_some(())
    }

    fn set_zone(&mut self, hours: i64) {
        self.zone_sign = Some(if hours < 0 { -1 } else { 1 });
        self.zone_hour = Some(hours.abs());
        self.zone_minute = Some(0);
    }

    fn is_utc(&self) -> bool {
        self.zone_hour == Some(0) && self.zone_minute == Some(0)
    }

    fn expects_time(&self, value: i64) -> bool {
        match self.time.len() {
            1 | 2 => value < 60,
            3 => value < 1000,
            _ => false,
        }
    }

    fn add_time(&mut self, value: i64) -> Option<()> {
        (self.time.len() < 4).then(|| self.time.push(value))
    }

    fn finish_time(&mut self, value: i64) {
        let _ = self.add_time(value);
        self.time.resize(4, 0);
    }

    fn legacy(&mut self, scanner: &mut Scanner<'_>, first: Token) -> Option<()> {
        let mut has_number = !self.day.is_empty();
        let mut token = first;
        while token != Token::End {
            match token {
                Token::Number { value, .. } => {
                    has_number = true;
                    self.legacy_number(scanner, value)?;
                }
                Token::AmPm(offset) if !self.time.is_empty() => self.hour_offset = Some(offset),
                Token::Month(month) => {
                    self.named_month = Some(month);
                    scanner.skip_symbol('-');
                }
                Token::ZoneName { hours, .. } if has_number => self.set_zone(hours),
                Token::AmPm(_) | Token::ZoneName { .. } | Token::TimeSeparator | Token::Word => {
                    if has_number || scanner.peek().is_number() {
                        return None;
                    }
                }
                Token::Symbol('+' | '-') if self.is_utc() || !self.time.is_empty() => {
                    self.zone_sign = token.sign();
                    self.legacy_offset(scanner)?;
                    has_number = true;
                }
                Token::Symbol('+' | '-' | ')') if has_number => return None,
                _ => {}
            }
            token = scanner.next();
        }
        Some(())
    }

    fn legacy_number(&mut self, scanner: &mut Scanner<'_>, value: i64) -> Option<()> {
        if scanner.skip_symbol(':') {
            if scanner.skip_symbol(':') {
                if !self.time.is_empty() {
                    return None;
                }
                self.time.extend([value, 0]);
                return Some(());
            }
            self.add_time(value)?;
            scanner.skip_symbol('.');
            return Some(());
        }
        if scanner.skip_symbol('.') && self.expects_time(value) {
            let _ = self.add_time(value);
            let Token::Number { value, length } = scanner.next() else { return None };
            self.finish_time(milliseconds(value, length));
            return Some(());
        }
        if self.zone_hour.is_some() && self.zone_minute.is_none() && value < 60 {
            self.zone_minute = Some(value);
            return Some(());
        }
        if self.expects_time(value) {
            self.finish_time(value);
            let next = scanner.peek();
            let ends = matches!(next, Token::End | Token::WhiteSpace) || next.is_z() || next.sign().is_some();
            return ends.then_some(());
        }
        if self.day.len() == 3 {
            return None;
        }
        self.day.push(value);
        scanner.skip_symbol('-');
        Some(())
    }

    fn legacy_offset(&mut self, scanner: &mut Scanner<'_>) -> Option<()> {
        let mut number = (0, 0);
        if let Token::Number { value, length } = scanner.peek() {
            scanner.next();
            number = (value, length);
        }
        let (value, length) = number;
        (self.zone_hour, self.zone_minute) = if scanner.peek() == Token::Symbol(':') {
            (Some(value), None)
        } else {
            match length {
                1 | 2 => (Some(value), Some(0)),
                3 | 4 => (Some(value / 100), Some(value % 100)),
                _ => return None,
            }
        };
        Some(())
    }

    fn finish_day(&self) -> Option<(i64, i64, i64)> {
        let is_day = |value: i64| (1..=31).contains(&value);
        let given = self.day.len();
        if given == 0 {
            return None;
        }
        let part = |index: usize| self.day.get(index).copied().unwrap_or(1);
        let (mut year, month, day) = match self.named_month {
            None if self.is_iso || !is_day(part(0)) => (part(0), part(1), part(2)),
            None => (part(2), part(0), part(1)),
            Some(month) if !is_day(part(0)) => (part(0), month, part(1)),
            Some(month) => (part(1), month, part(0)),
        };
        if !self.is_iso {
            year += match year {
                0..=49 => 2000,
                50..=99 => 1900,
                _ => 0,
            };
        }
        ((1..=12).contains(&month) && is_day(day)).then_some((year, month, day))
    }

    fn finish_time_of_day(&self) -> Option<[i64; 4]> {
        let part = |index: usize| self.time.get(index).copied().unwrap_or(0);
        let (mut hour, minute, second, millisecond) = (part(0), part(1), part(2), part(3));
        if let Some(offset) = self.hour_offset {
            if hour > 12 {
                return None;
            }
            hour = hour % 12 + offset;
        }
        let in_range = hour < 24 && minute < 60 && second < 60 && millisecond < 1000;
        let is_midnight = hour == 24 && minute == 0 && second == 0 && millisecond == 0;
        (in_range || is_midnight).then_some([hour, minute, second, millisecond])
    }

    fn finish(self, local: &Zone) -> Option<JsDate> {
        const MAX_YEAR: i64 = 1_000_000;
        const MAX_BEFORE_UTC: i64 = 8_640_000_000_000_000 + 864_000_000;
        let (year, month, day) = self.finish_day()?;
        let [hour, minute, second, millisecond] = self.finish_time_of_day()?;
        if year.abs() > MAX_YEAR {
            return None;
        }
        let fields = Civil { year, month, day, hour, minute, second, millisecond };
        let utc = match self.zone_sign {
            Some(sign) => {
                let seconds = (self.zone_hour.unwrap_or(0) * 60 + self.zone_minute.unwrap_or(0)) * 60;
                let wrapped = i32::try_from(seconds as u32).ok()?;
                fields.to_utc().millis() - sign * i64::from(wrapped) * 1000
            }
            None if fields.to_utc().millis().abs() > MAX_BEFORE_UTC => return None,
            None => local_to_utc(fields, local),
        };
        JsDate::from_f64(utc as f64)
    }
}

/// `Date` reads a repeated wall clock time as its first occurrence and moves a skipped one forward, both with
/// the offset in force before the change.
fn local_to_utc(fields: Civil, zone: &Zone) -> i64 {
    let local = fields.to_utc().millis();
    let day = crate::date::MS_PER_DAY;
    let before = zone.offset_at(JsDate(local - day));
    let candidate = JsDate(local - before);
    let after = zone.offset_at(candidate);
    if after == before {
        return candidate.millis();
    }
    let second = JsDate(local - after);
    if zone.offset_at(second) == after { second.millis() } else { candidate.millis() }
}
