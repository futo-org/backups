//! The response side of llhttp 9 in strict mode, as undici drives it.

const MAX_HEAD: usize = 16 * 1024;

#[derive(Debug, PartialEq)]
pub enum Event {
    Head(Head),
    Data(Vec<u8>),
    End(Reuse),
}

#[derive(Debug, Default, PartialEq)]
pub struct Head {
    pub status: u16,
    pub status_text: String,
    /// Names in lower case; every byte of a value is one character.
    pub headers: Vec<(String, String)>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Reuse {
    No,
    Default,
    ForMillis(u64),
}

#[derive(Debug, PartialEq)]
pub enum Failure {
    BadResponse,
    BadUpgrade,
    UnaskedUpgrade,
    HeadersOverflow,
    LengthMismatch,
    Protocol { reason: &'static str, rest: Vec<u8> },
}

struct Stop(&'static str, usize);

#[derive(Clone, Copy, Debug, PartialEq)]
enum State {
    Start,
    Protocol,
    ProtocolEnd,
    Major,
    Dot,
    Minor,
    VersionEnd,
    StatusDigit(u8),
    StatusEnd,
    Phrase,
    LineEnd,
    HeadersStart,
    FieldStart,
    Field,
    BeforeValue,
    EmptyValueEnd,
    AfterEmptyValue,
    ValueStart,
    Value,
    Length,
    LengthEnd,
    ValueEnd,
    AfterValue,
    HeadersEnd,
    ChunkSizeStart,
    ChunkSize,
    ExtensionStart,
    ExtensionName,
    ExtensionValue,
    ExtensionQuoted,
    ExtensionEscape,
    ExtensionQuotedEnd,
    ChunkSizeLineEnd,
    ChunkData,
    ChunkDataEnd,
    ChunkDataLineEnd,
    Body,
    UntilClose,
    Closed,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Field {
    General,
    Connection,
    Length,
    Encoding,
    Upgrade,
}

#[derive(Clone, Copy, Default)]
struct Flags {
    keep_alive: bool,
    close: bool,
    connection_upgrade: bool,
    upgrade: bool,
    chunked: bool,
    encoding: bool,
    length: bool,
    trailing: bool,
}

pub struct Parser {
    state: State,
    is_head_request: bool,
    protocol: Vec<u8>,
    version: (u8, u8),
    flags: Flags,
    status: u16,
    phrase: Vec<u8>,
    field: Field,
    name: Vec<u8>,
    value: Vec<u8>,
    headers: Vec<(String, String)>,
    head_size: usize,
    keep_alive: Option<String>,
    remaining: u64,
    /// undici adds up the digits by itself, whatever the characters are.
    declared: Option<f64>,
    received: f64,
    reuse: Reuse,
    persists: bool,
    is_answered: bool,
    is_over: bool,
}

const PROTOCOLS: [&[u8]; 3] = [b"HTTP", b"RTSP", b"ICE"];
const EXPECTED_PROTOCOL: &str = "Expected HTTP/, RTSP/ or ICE/";
const INVALID_STATUS: &str = "Invalid status code";
const INVALID_TOKEN: &str = "Invalid header token";
const INVALID_VALUE: &str = "Invalid header value char";
const INVALID_CHUNK_SIZE: &str = "Invalid character in chunk size";
const INVALID_EXTENSION: &str = "Invalid character in chunk extensions";
const MISSING_CR_AFTER_EXTENSION: &str = "Missing expected CR after chunk extension value";

pub fn is_token(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

fn is_text(byte: u8) -> bool {
    matches!(byte, b'\t' | 0x20..=0x7e | 0x80..)
}

pub fn latin1(bytes: &[u8]) -> String {
    bytes.iter().copied().map(char::from).collect()
}

impl Parser {
    pub fn new(is_head_request: bool) -> Self {
        Self {
            state: State::Start,
            is_head_request,
            protocol: Vec::new(),
            version: (0, 0),
            flags: Flags::default(),
            status: 0,
            phrase: Vec::new(),
            field: Field::General,
            name: Vec::new(),
            value: Vec::new(),
            headers: Vec::new(),
            head_size: 0,
            keep_alive: None,
            remaining: 0,
            declared: None,
            received: 0.0,
            reuse: Reuse::No,
            persists: false,
            is_answered: false,
            is_over: false,
        }
    }

    pub fn closes(&self) -> bool {
        self.is_answered && !self.persists
    }

    /// Reads one piece of the response. What follows the end of the response is ignored but costs the connection.
    pub fn feed(&mut self, chunk: &[u8], events: &mut Vec<Event>) -> Result<(), Failure> {
        let mut at = 0;
        if self.state == State::Phrase {
            // undici keeps only the last piece of the reason phrase.
            self.phrase.clear();
        }
        while at < chunk.len() && !self.is_over {
            at = match self.state {
                State::Body | State::ChunkData => self.take_data(chunk, at, events)?,
                State::UntilClose => {
                    self.emit(&chunk[at..], events);
                    chunk.len()
                }
                _ => match self.step(chunk[at], at) {
                    Ok(next) => self.after_step(next, chunk, events)?,
                    Err(Stop(reason, at)) => return Err(self.failure(reason, &chunk[at..])),
                },
            };
        }
        if chunk[at..].iter().any(|byte| !matches!(byte, b'\r' | b'\n'))
            && let Some(Event::End(reuse)) = events.last_mut()
        {
            *reuse = Reuse::No;
        }
        Ok(())
    }

    fn failure(&self, reason: &'static str, rest: &[u8]) -> Failure {
        if self.declared.is_some_and(|declared| declared != self.received) {
            return Failure::LengthMismatch;
        }
        Failure::Protocol { reason, rest: rest.to_vec() }
    }

    /// The server closed the connection after a response that was to end that way.
    pub fn finish(&mut self, events: &mut Vec<Event>) -> Result<(), Failure> {
        if self.state == State::UntilClose {
            return self.complete(events);
        }
        Err(self.failure("Invalid EOF state", b""))
    }

    fn emit(&mut self, data: &[u8], events: &mut Vec<Event>) {
        self.received += data.len() as f64;
        events.push(Event::Data(data.to_vec()));
    }

    fn take_data(&mut self, chunk: &[u8], at: usize, events: &mut Vec<Event>) -> Result<usize, Failure> {
        let available = &chunk[at..];
        let taken = usize::try_from(self.remaining).map_or(available.len(), |remaining| remaining.min(available.len()));
        self.emit(&available[..taken], events);
        self.remaining -= taken as u64;
        if self.remaining == 0 {
            if self.state == State::Body {
                self.complete(events)?;
            } else {
                self.state = State::ChunkDataEnd;
            }
        }
        Ok(at + taken)
    }

    fn step(&mut self, byte: u8, at: usize) -> Result<usize, Stop> {
        match self.state {
            State::Start
            | State::Protocol
            | State::ProtocolEnd
            | State::Major
            | State::Dot
            | State::Minor
            | State::VersionEnd
            | State::StatusDigit(_)
            | State::StatusEnd
            | State::Phrase
            | State::LineEnd => self.status_line(byte, at),
            State::HeadersStart
            | State::FieldStart
            | State::Field
            | State::BeforeValue
            | State::EmptyValueEnd
            | State::AfterEmptyValue
            | State::ValueStart
            | State::Value
            | State::Length
            | State::LengthEnd
            | State::ValueEnd
            | State::AfterValue
            | State::HeadersEnd => self.header(byte, at),
            State::Closed if matches!(byte, b'\r' | b'\n') => Ok(at + 1),
            State::Closed => Err(Stop("Data after `Connection: close`", at + 1)),
            _ => self.chunk(byte, at),
        }
    }

    fn go(&mut self, state: State, at: usize) -> Result<usize, Stop> {
        self.state = state;
        Ok(at)
    }

    fn status_line(&mut self, byte: u8, at: usize) -> Result<usize, Stop> {
        match self.state {
            State::Start => match byte {
                b'\r' | b'\n' => Ok(at + 1),
                _ => {
                    self.protocol.clear();
                    self.phrase.clear();
                    self.go(State::Protocol, at)
                }
            },
            State::Protocol => {
                self.protocol.push(byte);
                if PROTOCOLS.contains(&&*self.protocol) {
                    return self.go(State::ProtocolEnd, at + 1);
                }
                let is_possible = PROTOCOLS.iter().any(|known| known.starts_with(&self.protocol));
                if is_possible { Ok(at + 1) } else { Err(Stop(EXPECTED_PROTOCOL, at)) }
            }
            State::ProtocolEnd if byte == b'/' => self.go(State::Major, at + 1),
            State::ProtocolEnd => Err(Stop(EXPECTED_PROTOCOL, at)),
            State::Major if byte.is_ascii_digit() => {
                self.version.0 = byte - b'0';
                self.go(State::Dot, at + 1)
            }
            State::Major => Err(Stop("Invalid major version", at)),
            State::Dot if byte == b'.' => self.go(State::Minor, at + 1),
            State::Dot => Err(Stop("Expected dot", at)),
            State::Minor if byte.is_ascii_digit() => {
                self.version.1 = byte - b'0';
                let is_known = matches!(self.version, (0, 9) | (1, 0 | 1) | (2, 0));
                if is_known { self.go(State::VersionEnd, at + 1) } else { Err(Stop("Invalid HTTP version", at + 1)) }
            }
            State::Minor => Err(Stop("Invalid minor version", at)),
            State::VersionEnd if byte == b' ' => {
                self.status = 0;
                self.go(State::StatusDigit(1), at + 1)
            }
            State::VersionEnd => Err(Stop("Expected space after version", at)),
            State::StatusDigit(position) if byte.is_ascii_digit() => {
                self.status = self.status * 10 + u16::from(byte - b'0');
                let next = if position == 3 { State::StatusEnd } else { State::StatusDigit(position + 1) };
                self.go(next, at + 1)
            }
            State::StatusDigit(_) => Err(Stop(INVALID_STATUS, at)),
            State::StatusEnd => match byte {
                b' ' => self.go(State::Phrase, at + 1),
                b'\r' => self.go(State::LineEnd, at + 1),
                b'\n' => Err(Stop("Invalid response status", at + 1)),
                _ => Err(Stop("Invalid response status", at)),
            },
            State::Phrase => match byte {
                b'\r' => self.go(State::LineEnd, at + 1),
                b'\n' => Err(Stop("Missing expected CR after response line", at + 1)),
                _ => {
                    self.phrase.push(byte);
                    Ok(at + 1)
                }
            },
            _ if matches!(byte, b'\r' | b'\n') => self.go(State::HeadersStart, at + 1),
            _ => Err(Stop("Expected LF after CR", at)),
        }
    }

    fn header(&mut self, byte: u8, at: usize) -> Result<usize, Stop> {
        match self.state {
            State::HeadersStart if byte == b' ' => Err(Stop("Unexpected space after start line", at + 1)),
            State::HeadersStart | State::FieldStart => match byte {
                b'\r' => self.go(State::HeadersEnd, at + 1),
                b'\n' => Err(Stop("Invalid header field char", at + 1)),
                b':' => Err(Stop(INVALID_TOKEN, at)),
                _ => {
                    self.name.clear();
                    self.go(State::Field, at)
                }
            },
            State::Field => self.header_name(byte, at),
            State::BeforeValue => match byte {
                b' ' | b'\t' => Ok(at + 1),
                b'\r' => self.go(State::EmptyValueEnd, at + 1),
                b'\n' => Err(Stop(INVALID_VALUE, at + 1)),
                _ => self.go(State::ValueStart, at),
            },
            State::EmptyValueEnd if byte == b'\n' => self.go(State::AfterEmptyValue, at + 1),
            State::EmptyValueEnd => Err(Stop("Expected LF after CR", at)),
            State::AfterEmptyValue if matches!(byte, b' ' | b'\t') => Err(Stop(INVALID_VALUE, at + 1)),
            State::AfterEmptyValue if self.field == Field::Length => Err(Stop("Empty Content-Length", at)),
            State::AfterEmptyValue => {
                self.end_value();
                self.go(State::FieldStart, at)
            }
            State::ValueStart => self.start_value(at),
            State::Value | State::Length | State::LengthEnd => self.header_value(byte, at),
            State::ValueEnd if byte == b'\n' => self.go(State::AfterValue, at + 1),
            State::ValueEnd => Err(Stop("Missing expected LF after header value", at)),
            State::AfterValue if matches!(byte, b' ' | b'\t') => {
                Err(Stop("Unexpected whitespace after header value", at))
            }
            State::AfterValue => {
                self.apply_value();
                self.go(State::FieldStart, at)
            }
            _ if byte == b'\n' => Ok(at + 1),
            _ => Err(Stop("Expected LF after headers", at)),
        }
    }

    fn header_name(&mut self, byte: u8, at: usize) -> Result<usize, Stop> {
        if is_token(byte) {
            self.name.push(byte);
            return Ok(at + 1);
        }
        self.name.make_ascii_lowercase();
        let known = match &*self.name {
            b"connection" | b"proxy-connection" => Some(Field::Connection),
            b"content-length" => Some(Field::Length),
            b"transfer-encoding" => Some(Field::Encoding),
            b"upgrade" => Some(Field::Upgrade),
            _ => None,
        };
        match byte {
            b':' => {}
            b' ' if known.is_some() => return Err(Stop("Invalid header field char", at + 1)),
            _ => return Err(Stop(INVALID_TOKEN, at)),
        }
        self.field = known.unwrap_or(Field::General);
        self.value.clear();
        self.count(self.name.len());
        match self.field {
            Field::Encoding if self.flags.length => {
                Err(Stop("Transfer-Encoding can't be present with Content-Length", at + 1))
            }
            Field::Length if self.flags.encoding => {
                Err(Stop("Content-Length can't be present with Transfer-Encoding", at + 1))
            }
            _ => self.go(State::BeforeValue, at + 1),
        }
    }

    fn start_value(&mut self, at: usize) -> Result<usize, Stop> {
        let state = match self.field {
            Field::Length if self.flags.length => return Err(Stop("Duplicate Content-Length", at)),
            Field::Length => {
                self.remaining = 0;
                State::Length
            }
            Field::Encoding => {
                self.flags.encoding = true;
                self.flags.chunked = false;
                State::Value
            }
            Field::Upgrade => {
                self.flags.upgrade = true;
                State::Value
            }
            Field::General | Field::Connection => State::Value,
        };
        self.go(state, at)
    }

    fn header_value(&mut self, byte: u8, at: usize) -> Result<usize, Stop> {
        if self.state == State::Length && byte.is_ascii_digit() {
            self.value.push(byte);
            let digit = u64::from(byte - b'0');
            let Some(length) = self.remaining.checked_mul(10).and_then(|length| length.checked_add(digit)) else {
                self.end_value();
                return Err(Stop("Content-Length overflow", at + 1));
            };
            self.remaining = length;
            return Ok(at + 1);
        }
        let is_length = self.state != State::Value;
        match byte {
            b'\r' => {
                self.flags.length |= is_length;
                self.end_value();
                self.go(State::ValueEnd, at + 1)
            }
            b'\n' => {
                self.end_value();
                Err(Stop("Missing expected CR after header value", at))
            }
            b' ' | b'\t' if is_length => {
                self.value.push(byte);
                self.go(State::LengthEnd, at + 1)
            }
            _ if is_length => {
                self.end_value();
                Err(Stop("Invalid character in Content-Length", at))
            }
            _ if is_text(byte) => {
                self.value.push(byte);
                Ok(at + 1)
            }
            _ => {
                self.end_value();
                Err(Stop(INVALID_VALUE, at))
            }
        }
    }

    fn count(&mut self, size: usize) {
        self.head_size += size;
    }

    fn end_value(&mut self) {
        self.count(self.value.len());
        let (name, value) = (latin1(&self.name), latin1(&self.value));
        match &*name {
            "content-length" => {
                let start = self.declared.unwrap_or(0.0);
                let sum = self.value.iter().fold(start, |sum, byte| sum * 10.0 + f64::from(*byte) - 48.0);
                self.declared = Some(sum);
            }
            "keep-alive" => match &mut self.keep_alive {
                Some(known) if !known.is_empty() => {
                    known.push(',');
                    known.push_str(&value);
                }
                known => *known = Some(value.clone()),
            },
            _ => {}
        }
        if !self.flags.trailing {
            self.headers.push((name, value));
        }
    }

    fn apply_value(&mut self) {
        let mut elements = self.value.split(|byte| *byte == b',').map(|element| {
            let start = element.iter().position(|byte| !matches!(byte, b' ' | b'\t')).unwrap_or(element.len());
            let end = element.iter().rposition(|byte| *byte != b' ').map_or(start, |last| last + 1);
            &element[start..end.max(start)]
        });
        match self.field {
            Field::Encoding => {
                self.flags.chunked = elements.next_back().is_some_and(|last| last.eq_ignore_ascii_case(b"chunked"));
            }
            Field::Connection => {
                for element in elements {
                    self.flags.keep_alive |= element.eq_ignore_ascii_case(b"keep-alive");
                    self.flags.close |= element.eq_ignore_ascii_case(b"close");
                    self.flags.connection_upgrade |= element.eq_ignore_ascii_case(b"upgrade");
                }
            }
            Field::General | Field::Length | Field::Upgrade => {}
        }
    }

    fn chunk(&mut self, byte: u8, at: usize) -> Result<usize, Stop> {
        match self.state {
            State::ChunkSizeStart | State::ChunkSize if byte.is_ascii_hexdigit() => {
                let digit = u64::from(char::from(byte).to_digit(16).unwrap_or_default());
                let size = if self.state == State::ChunkSize { self.remaining } else { 0 };
                let Some(size) = size.checked_mul(16).and_then(|size| size.checked_add(digit)) else {
                    return Err(Stop("Chunk size overflow", at + 1));
                };
                self.remaining = size;
                self.go(State::ChunkSize, at + 1)
            }
            State::ChunkSizeStart => Err(Stop(INVALID_CHUNK_SIZE, at)),
            State::ChunkSize => match byte {
                b' ' | b'\t' => Err(Stop(INVALID_CHUNK_SIZE, at + 1)),
                b'\r' => self.go(State::ChunkSizeLineEnd, at + 1),
                b'\n' => Err(Stop("Missing expected CR after chunk size", at + 1)),
                b';' => self.go(State::ExtensionStart, at + 1),
                _ => Err(Stop(INVALID_CHUNK_SIZE, at)),
            },
            State::ChunkSizeLineEnd if byte == b'\n' => {
                self.flags.trailing = self.remaining == 0;
                self.go(if self.remaining == 0 { State::FieldStart } else { State::ChunkData }, at + 1)
            }
            State::ChunkSizeLineEnd => Err(Stop("Expected LF after chunk size", at)),
            State::ChunkDataEnd => match byte {
                b'\r' => self.go(State::ChunkDataLineEnd, at + 1),
                b'\n' => Err(Stop("Missing expected CR after chunk data", at + 1)),
                _ => Err(Stop("Expected LF after chunk data", at)),
            },
            State::ChunkDataLineEnd if byte == b'\n' => self.go(State::ChunkSizeStart, at + 1),
            State::ChunkDataLineEnd => Err(Stop("Expected LF after chunk data", at)),
            _ => self.chunk_extension(byte, at),
        }
    }

    fn chunk_extension(&mut self, byte: u8, at: usize) -> Result<usize, Stop> {
        match (self.state, byte) {
            (State::ExtensionStart, b' ' | b'\r') => Err(Stop(INVALID_EXTENSION, at + 1)),
            (State::ExtensionStart, _) => self.go(State::ExtensionName, at),
            (State::ExtensionEscape, _) if is_text(byte) => self.go(State::ExtensionQuoted, at + 1),
            (State::ExtensionEscape, _) => Err(Stop("Invalid quoted-pair in chunk extensions quoted value", at + 1)),
            (State::ExtensionQuoted, b'"') => self.go(State::ExtensionQuotedEnd, at + 1),
            (State::ExtensionQuoted, b'\\') => self.go(State::ExtensionEscape, at + 1),
            (State::ExtensionQuoted, _) if is_text(byte) => Ok(at + 1),
            (State::ExtensionQuoted, _) => Err(Stop("Invalid character in chunk extensions quoted value", at + 1)),
            (State::ExtensionName | State::ExtensionValue, _) if is_token(byte) => Ok(at + 1),
            (State::ExtensionName, b'=') => self.go(State::ExtensionValue, at + 1),
            (State::ExtensionValue, b'"') => self.go(State::ExtensionQuoted, at + 1),
            (_, b';') => self.go(State::ExtensionStart, at + 1),
            (_, b'\r') => self.go(State::ChunkSizeLineEnd, at + 1),
            (State::ExtensionName, b'\n') => Err(Stop("Missing expected CR after chunk extension name", at)),
            (State::ExtensionName, _) => Err(Stop("Invalid character in chunk extensions name", at + 1)),
            (_, b'\n') => Err(Stop(MISSING_CR_AFTER_EXTENSION, at)),
            (State::ExtensionValue, _) => Err(Stop("Invalid character in chunk extensions value", at + 1)),
            _ => Err(Stop("Invalid character in chunk extensions quote value", at)),
        }
    }

    fn after_step(&mut self, next: usize, chunk: &[u8], events: &mut Vec<Event>) -> Result<usize, Failure> {
        if self.head_size >= MAX_HEAD {
            return Err(Failure::HeadersOverflow);
        }
        if self.state == State::HeadersEnd && next > 0 && chunk[next - 1] == b'\n' {
            if self.flags.trailing {
                self.complete(events)?;
            } else {
                self.end_head(events)?;
            }
        }
        Ok(next)
    }

    fn needs_eof(&self) -> bool {
        let Flags { chunked, encoding, length, .. } = self.flags;
        let has_no_body = self.status < 200 || matches!(self.status, 204 | 304);
        !has_no_body && ((encoding && !chunked) || !(chunked || length))
    }

    fn keeps_alive(&self) -> bool {
        let is_persistent =
            if self.version.0 > 0 && self.version.1 > 0 { !self.flags.close } else { self.flags.keep_alive };
        is_persistent && !self.needs_eof()
    }

    fn end_head(&mut self, events: &mut Vec<Event>) -> Result<(), Failure> {
        if self.status == 100 {
            return Err(Failure::BadResponse);
        }
        if self.status == 101 {
            let is_upgrade = self.flags.upgrade && self.flags.connection_upgrade;
            return Err(if is_upgrade { Failure::BadUpgrade } else { Failure::UnaskedUpgrade });
        }
        self.head_size = 0;
        let headers = std::mem::take(&mut self.headers);
        if self.status < 200 {
            return self.complete(events);
        }
        self.is_answered = true;
        self.persists = self.keeps_alive() && !self.has_unread_body();
        self.reuse = if self.persists && !self.is_head_request { self.reuse_after() } else { Reuse::No };
        if self.is_head_request || matches!(self.status, 204 | 304) {
            self.declared = None;
        }
        let status_text = String::from_utf8_lossy(&self.phrase).into_owned();
        events.push(Event::Head(Head { status: self.status, status_text, headers }));
        let is_empty = self.is_head_request || matches!(self.status, 204 | 304);
        self.state = match self.flags {
            _ if is_empty => return self.complete(events),
            Flags { chunked: true, .. } => State::ChunkSizeStart,
            Flags { encoding: true, .. } | Flags { length: false, .. } => State::UntilClose,
            _ if self.remaining == 0 => return self.complete(events),
            _ => State::Body,
        };
        Ok(())
    }

    fn has_unread_body(&self) -> bool {
        let is_announced = self.declared.is_some_and(|declared| declared > 0.0) || self.flags.encoding;
        matches!(self.status, 204 | 304) && is_announced
    }

    fn reuse_after(&self) -> Reuse {
        match self.keep_alive.as_deref().filter(|hint| !hint.is_empty()).and_then(seconds) {
            None => Reuse::Default,
            Some(seconds) => match (seconds * 1000.0 - THRESHOLD_MS).min(MAX_KEEP_ALIVE_MS) {
                left if left <= 0.0 => Reuse::No,
                left => Reuse::ForMillis(left as u64),
            },
        }
    }

    fn complete(&mut self, events: &mut Vec<Event>) -> Result<(), Failure> {
        if self.is_answered {
            if self.declared.is_some_and(|declared| declared != self.received) {
                return Err(Failure::LengthMismatch);
            }
            events.push(Event::End(self.reuse));
            self.is_over = true;
            return Ok(());
        }
        self.state = if self.keeps_alive() { State::Start } else { State::Closed };
        self.flags = Flags::default();
        self.keep_alive = None;
        self.declared = None;
        Ok(())
    }
}

const THRESHOLD_MS: f64 = 2000.0;
const MAX_KEEP_ALIVE_MS: f64 = 600_000.0;

/// `/(?:^|,)[\t ]*timeout=(\d+)/i`, as undici reads a `Keep-Alive` header.
fn seconds(hint: &str) -> Option<f64> {
    let hint = hint.to_ascii_lowercase();
    hint.split(',').find_map(|element| {
        let rest = element.trim_start_matches([' ', '\t']).strip_prefix("timeout=")?;
        rest.split(|character: char| !character.is_ascii_digit()).next()?.parse().ok()
    })
}
