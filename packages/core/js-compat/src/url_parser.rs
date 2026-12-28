use std::borrow::Cow;
use std::ops::Range;

use crate::uri::{escape_into, escaped_byte};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Record {
    pub(crate) scheme: String,
    pub(crate) username: String,
    pub(crate) password: String,
    pub(crate) host: Option<String>,
    pub(crate) port: Option<u16>,
    pub(crate) path: String,
    pub(crate) is_opaque: bool,
    pub(crate) query: Option<String>,
    pub(crate) fragment: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum EscapeSet {
    Control,
    Fragment,
    Query,
    SpecialQuery,
    Path,
    UserInfo,
}

impl EscapeSet {
    fn contains(self, byte: u8) -> bool {
        match byte {
            0..=0x1f | 0x7f => true,
            b' ' | b'"' | b'<' | b'>' => self != Self::Control,
            b'`' => matches!(self, Self::Fragment | Self::Path | Self::UserInfo),
            b'#' => self >= Self::Query,
            b'\'' => self == Self::SpecialQuery,
            b'?' | b'^' | b'{' | b'}' => self >= Self::Path,
            b'/' | b':' | b';' | b'=' | b'@' | b'[' | b'\\' | b']' | b'|' => self == Self::UserInfo,
            _ => false,
        }
    }
}

fn escape(out: &mut String, text: &str, set: EscapeSet) {
    for character in text.chars() {
        if u8::try_from(character).is_ok_and(|byte| byte.is_ascii() && !set.contains(byte)) {
            out.push(character);
        } else {
            character.encode_utf8(&mut [0; 4]).bytes().for_each(|byte| escape_into(out, byte));
        }
    }
}

fn escaped(text: &str, set: EscapeSet) -> String {
    let mut out = String::with_capacity(text.len());
    escape(&mut out, text, set);
    out
}

fn default_port(scheme: &str) -> Option<u16> {
    match scheme {
        "http" | "ws" => Some(80),
        "https" | "wss" => Some(443),
        "ftp" => Some(21),
        _ => None,
    }
}

fn is_slash(character: char) -> bool {
    matches!(character, '/' | '\\')
}

fn is_drive_letter(text: &str) -> bool {
    matches!(text.as_bytes(), [letter, b':' | b'|'] if letter.is_ascii_alphabetic())
}

fn starts_with_drive_letter(text: &str) -> bool {
    text.get(..2).is_some_and(is_drive_letter)
        && matches!(text.as_bytes().get(2), None | Some(b'/' | b'\\' | b'?' | b'#'))
}

/// The first segment of a `file:` path when it is a drive such as `/C:`.
fn drive(path: &str) -> Option<&str> {
    let first = path.get(..3).filter(|_| matches!(path.as_bytes().get(3), None | Some(b'/')))?;
    matches!(first.as_bytes(), [b'/', letter, b':'] if letter.is_ascii_alphabetic()).then_some(first)
}

pub(crate) fn without_line_breaks(text: &str) -> Cow<'_, str> {
    if text.contains(['\t', '\n', '\r']) {
        Cow::Owned(text.replace(['\t', '\n', '\r'], ""))
    } else {
        Cow::Borrowed(text)
    }
}

fn split_scheme(input: &str) -> Option<(String, &str)> {
    let (scheme, rest) = input.split_once(':')?;
    let is_scheme = scheme.starts_with(|first: char| first.is_ascii_alphabetic())
        && scheme.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"+-.".contains(&byte));
    is_scheme.then(|| (scheme.to_ascii_lowercase(), rest))
}

fn dots(segment: &str) -> Option<usize> {
    let mut rest = segment;
    let mut count = 0;
    while !rest.is_empty() {
        rest = rest.strip_prefix('.').or_else(|| rest.strip_prefix("%2e")).or_else(|| rest.strip_prefix("%2E"))?;
        count += 1;
    }
    (1..=2).contains(&count).then_some(count)
}

fn unescaped(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let byte = escaped_byte(bytes, at);
        out.push(byte.unwrap_or(bytes[at]));
        at += if byte.is_some() { 3 } else { 1 };
    }
    out
}

/// Node lowercases an ASCII domain without looking into its `xn--` labels, which the `idna` crate validates.
fn punycode_domain(host: &str) -> Option<String> {
    let mut domain = unescaped(host);
    domain.make_ascii_lowercase();
    let mut labels = domain.split(|byte| *byte == b'.');
    let last = domain.strip_suffix(b".").unwrap_or(&domain).rsplit(|byte| *byte == b'.').next()?;
    let ends_in_number = last.iter().all(u8::is_ascii_digit) && !last.is_empty()
        || last.strip_prefix(b"0x").is_some_and(|digits| digits.iter().all(u8::is_ascii_hexdigit));
    let is_allowed = |byte: &u8| byte.is_ascii_graphic() && !b"#/:<>?@[\\]^|%".contains(byte);
    if ends_in_number || !labels.any(|label| label.starts_with(b"xn--")) || !domain.iter().all(is_allowed) {
        return None;
    }
    String::from_utf8(domain).ok()
}

fn has_nested_punycode(host: &str) -> bool {
    let mut encoded = host.split('.').filter_map(|label| label.strip_prefix("xn--"));
    encoded.any(|label| idna::punycode::decode_to_string(label).is_some_and(|label| label.starts_with("xn--")))
}

impl Record {
    pub(crate) fn parse(input: &str, base: Option<&Self>) -> Option<Self> {
        let input = without_line_breaks(input.trim_matches(|character| character <= ' '));
        let Some((scheme, rest)) = split_scheme(&input) else {
            let base = base?;
            if base.is_opaque {
                let fragment = input.strip_prefix('#')?;
                return Some(Self { fragment: Some(escaped(fragment, EscapeSet::Fragment)), ..base.clone() });
            }
            let url = Self { scheme: base.scheme.clone(), ..Self::default() };
            return if base.scheme == "file" { url.file(&input, Some(base)) } else { url.relative(&input, base) };
        };
        let same_scheme = base.filter(|base| base.scheme == scheme);
        let mut url = Self { scheme, ..Self::default() };
        if url.scheme == "file" {
            return url.file(rest, same_scheme.filter(|base| !base.is_opaque));
        }
        if url.is_special() {
            return match same_scheme {
                Some(base) if !rest.starts_with("//") => url.relative(rest, base),
                _ => url.authority(rest.trim_start_matches(is_slash)),
            };
        }
        if let Some(authority) = rest.strip_prefix("//") {
            return url.authority(authority);
        }
        if let Some(path) = rest.strip_prefix('/') {
            return Some(url.path_and_rest(path));
        }
        url.is_opaque = true;
        let end = rest.find(['?', '#']).unwrap_or(rest.len());
        escape(&mut url.path, &rest[..end], EscapeSet::Control);
        if end < rest.len() && url.path.ends_with(' ') {
            url.path.pop();
            url.path.push_str("%20");
        }
        Some(url.query_and_fragment(&rest[end..]))
    }

    pub(crate) fn is_special(&self) -> bool {
        self.scheme == "file" || default_port(&self.scheme).is_some()
    }

    pub(crate) fn accepts_credentials(&self) -> bool {
        self.host.as_ref().is_some_and(|host| !host.is_empty()) && self.scheme != "file"
    }

    fn is_separator(&self, character: char) -> bool {
        character == '/' || character == '\\' && self.is_special()
    }

    fn relative(mut self, rest: &str, base: &Self) -> Option<Self> {
        let after_slash = rest.strip_prefix(|first| self.is_separator(first));
        if let Some(path) = after_slash {
            if self.is_special() && path.starts_with(is_slash) {
                return self.authority(path.trim_start_matches(is_slash));
            }
            if let Some(authority) = path.strip_prefix('/') {
                return self.authority(authority);
            }
        }
        self.username.clone_from(&base.username);
        self.password.clone_from(&base.password);
        self.host.clone_from(&base.host);
        self.port = base.port;
        match after_slash {
            Some(path) => Some(self.path_and_rest(path)),
            None => Some(self.relative_path(rest, base, true)),
        }
    }

    fn relative_path(mut self, rest: &str, base: &Self, keeps_directory: bool) -> Self {
        if rest.is_empty() || rest.starts_with(['?', '#']) {
            self.path.clone_from(&base.path);
            self.query.clone_from(&base.query);
            return self.query_and_fragment(rest);
        }
        if keeps_directory {
            self.path.clone_from(&base.path);
            self.shorten_path();
        }
        self.path_and_rest(rest)
    }

    fn file(mut self, rest: &str, base: Option<&Self>) -> Option<Self> {
        self.host = Some(String::new());
        let has_drive = |rest: &str| starts_with_drive_letter(rest);
        let Some(path) = rest.strip_prefix(is_slash) else {
            let Some(base) = base else {
                return Some(self.path_and_rest(rest));
            };
            self.host.clone_from(&base.host);
            return Some(self.relative_path(rest, base, !has_drive(rest)));
        };
        let Some(authority) = path.strip_prefix(is_slash) else {
            if let Some(base) = base {
                self.host.clone_from(&base.host);
                if let Some(drive) = drive(&base.path).filter(|_| !has_drive(path)) {
                    drive.clone_into(&mut self.path);
                }
            }
            return Some(self.path_and_rest(path));
        };
        let end = authority.find(['/', '\\', '?', '#']).unwrap_or(authority.len());
        let (host, path) = authority.split_at(end);
        if is_drive_letter(host) {
            return Some(self.path_and_rest(authority));
        }
        if !host.is_empty() {
            self.host = Some(self.parse_host(host)?).filter(|host| host != "localhost").or(self.host);
        }
        Some(self.path_start(path))
    }

    fn authority(mut self, rest: &str) -> Option<Self> {
        let end = rest.find(|character| matches!(character, '?' | '#') || self.is_separator(character));
        let (authority, path) = rest.split_at(end.unwrap_or(rest.len()));
        let mut host = authority;
        if let Some((credentials, after)) = authority.rsplit_once('@') {
            let (username, password) = credentials.split_once(':').unwrap_or((credentials, ""));
            self.set_username(username);
            self.set_password(password);
            host = Some(after).filter(|host| !host.is_empty())?;
        }
        if let Some(port) = port_separator(host) {
            self.port = self.parse_port(&host[port + 1..])?;
            host = Some(&host[..port]).filter(|host| !host.is_empty())?;
        }
        if host.is_empty() && self.is_special() {
            return None;
        }
        self.host = Some(self.parse_host(host)?);
        Some(self.path_start(path))
    }

    fn parse_port(&self, digits: &str) -> Option<Option<u16>> {
        if digits.is_empty() {
            return Some(None);
        }
        let port = digits.bytes().all(|byte| byte.is_ascii_digit()).then(|| digits.parse().ok())??;
        Some((default_port(&self.scheme) != Some(port)).then_some(port))
    }

    fn parse_host(&self, host: &str) -> Option<String> {
        if self.is_special() {
            punycode_domain(host)
                .or_else(|| Some(url::Host::parse(host).ok()?.to_string()).filter(|host| !has_nested_punycode(host)))
        } else if host.is_empty() {
            Some(String::new())
        } else {
            Some(url::Host::parse_opaque(host).ok()?.to_string())
        }
    }

    fn path_start(self, rest: &str) -> Self {
        match rest.strip_prefix(|first| self.is_separator(first)) {
            Some(path) => self.path_and_rest(path),
            None if self.is_special() => self.path_and_rest(rest),
            None => self.query_and_fragment(rest),
        }
    }

    fn path_and_rest(mut self, rest: &str) -> Self {
        let end = rest.find(['?', '#']).unwrap_or(rest.len());
        self.push_path(&rest[..end]);
        self.query_and_fragment(&rest[end..])
    }

    fn query_and_fragment(mut self, rest: &str) -> Self {
        let (query, fragment) = match rest.split_once('#') {
            Some((query, fragment)) => (query, Some(fragment)),
            None => (rest, None),
        };
        self.fragment = fragment.map(|fragment| escaped(fragment, EscapeSet::Fragment));
        if let Some(query) = query.strip_prefix('?') {
            self.set_query(Some(query));
        }
        self
    }

    fn push_path(&mut self, path: &str) {
        let is_special = self.is_special();
        let mut segments = path.split(|character| character == '/' || character == '\\' && is_special).peekable();
        while let Some(segment) = segments.next() {
            let is_last = segments.peek().is_none();
            if let Some(dots) = dots(segment) {
                if dots == 2 {
                    self.shorten_path();
                }
                if is_last {
                    self.path.push('/');
                }
                continue;
            }
            let is_drive = self.path.is_empty() && self.scheme == "file" && is_drive_letter(segment);
            self.path.push('/');
            if is_drive {
                self.path.push_str(&segment[..1]);
                self.path.push(':');
            } else {
                escape(&mut self.path, segment, EscapeSet::Path);
            }
        }
    }

    fn shorten_path(&mut self) {
        if self.scheme == "file" && drive(&self.path) == Some(&self.path) {
            return;
        }
        self.path.truncate(self.path.rfind('/').unwrap_or(0));
    }

    pub(crate) fn set_username(&mut self, username: &str) {
        self.username = escaped(username, EscapeSet::UserInfo);
    }

    pub(crate) fn set_password(&mut self, password: &str) {
        self.password = escaped(password, EscapeSet::UserInfo);
    }

    pub(crate) fn set_path(&mut self, path: &str) {
        self.path.clear();
        match path.strip_prefix(|first| self.is_separator(first)) {
            Some(path) => self.push_path(path),
            None if path.is_empty() && !self.is_special() && self.host.is_some() => {}
            None => self.push_path(path),
        }
    }

    pub(crate) fn set_query(&mut self, query: Option<&str>) {
        let set = if self.is_special() { EscapeSet::SpecialQuery } else { EscapeSet::Query };
        self.query = query.map(|query| escaped(query, set));
    }

    pub(crate) fn set_fragment(&mut self, fragment: Option<&str>) {
        self.fragment = fragment.map(|fragment| escaped(fragment, EscapeSet::Fragment));
    }

    pub(crate) fn origin(&self) -> String {
        if self.scheme == "blob" {
            return Self::parse(&self.path, None)
                .filter(|url| matches!(url.scheme.as_str(), "http" | "https"))
                .map_or_else(|| "null".to_owned(), |url| url.origin());
        }
        let Some(host) = self.host.as_ref().filter(|_| default_port(&self.scheme).is_some()) else {
            return "null".to_owned();
        };
        let mut out = format!("{}://{host}", self.scheme);
        self.write_port(&mut out);
        out
    }

    fn write_port(&self, out: &mut String) {
        if let Some(port) = self.port {
            out.push(':');
            out.push_str(&port.to_string());
        }
    }

    /// The URL as text, and where its `host` is in it.
    pub(crate) fn serialize(&self) -> (String, Range<usize>) {
        let mut out = format!("{}:", self.scheme);
        let mut host_range = 0..0;
        if let Some(host) = &self.host {
            out.push_str("//");
            if !self.username.is_empty() || !self.password.is_empty() {
                out.push_str(&self.username);
                if !self.password.is_empty() {
                    out.push(':');
                    out.push_str(&self.password);
                }
                out.push('@');
            }
            host_range.start = out.len();
            out.push_str(host);
            self.write_port(&mut out);
            host_range.end = out.len();
        } else if !self.is_opaque && self.path.starts_with("//") {
            out.push_str("/.");
        }
        out.push_str(&self.path);
        for (mark, part) in [('?', &self.query), ('#', &self.fragment)] {
            if let Some(part) = part {
                out.push(mark);
                out.push_str(part);
            }
        }
        (out, host_range)
    }
}

fn port_separator(host: &str) -> Option<usize> {
    let mut is_inside_brackets = false;
    host.bytes().position(|byte| {
        match byte {
            b'[' => is_inside_brackets = true,
            b']' => is_inside_brackets = false,
            _ => {}
        }
        byte == b':' && !is_inside_brackets
    })
}
