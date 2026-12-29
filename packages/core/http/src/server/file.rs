use std::io::{ErrorKind, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use component::{Error, Result};
use futures::TryStreamExt;
use http::header::{
    ACCEPT_RANGES, CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, ETAG, HeaderName,
    HeaderValue, IF_MATCH, IF_MODIFIED_SINCE, IF_NONE_MATCH, IF_RANGE, IF_UNMODIFIED_SINCE, LAST_MODIFIED, RANGE,
};
use http::{Method, StatusCode};
use http_body_util::{BodyExt, StreamBody};
use hyper::body::Frame;
use js_compat::numbers::{parse_int_decimal, round};
use js_compat::uri::encode_uri_component;
use js_compat::{JsDate, JsObject, Zone, parse_date};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

use super::body::FOREIGN_HTTP_ERROR;
use super::head::Head;
use super::reply::{Body, Conditions, empty, lists_tag};
use super::text::header_value;

const CHUNK: usize = 64 * 1024;

/// `response.download(path, filename, { dotfiles: 'allow', headers: { 'Content-Type': content_type } })`
#[derive(Clone, Debug)]
pub struct FileDownload {
    pub path: PathBuf,
    pub filename: String,
    pub content_type: String,
}

fn is_latin1_text(character: char) -> bool {
    matches!(character, ' '..='~' | '\u{a0}'..='\u{ff}')
}

fn has_escape(name: &str) -> bool {
    name.as_bytes().windows(3).any(|part| part[0] == b'%' && part[1..].iter().all(u8::is_ascii_hexdigit))
}

fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

fn extended(text: &str) -> String {
    let mut value = "UTF-8''".to_owned();
    for character in encode_uri_component(text).chars() {
        match character {
            '\'' | '(' | ')' | '*' => value.push_str(&format!("%{:02X}", u32::from(character))),
            character => value.push(character),
        }
    }
    value
}

/// `contentDisposition(filename)`
fn content_disposition(filename: &str) -> String {
    let name = filename.trim_end_matches('/').rsplit('/').next().unwrap_or_default();
    let is_text = |character| is_latin1_text(character) || matches!(character, '\u{80}'..='\u{9f}');
    let is_quotable = !name.is_empty() && name.chars().all(is_text);
    let placeholder = |character: char| "?".repeat(character.len_utf16());
    let fallback: String = name
        .chars()
        .map(|character| if is_latin1_text(character) { character.to_string() } else { placeholder(character) })
        .collect();
    let has_fallback = fallback != name;
    let mut value = "attachment".to_owned();
    if is_quotable || has_fallback {
        value.push_str("; filename=");
        value.push_str(&quoted(&fallback));
    }
    if has_fallback || !is_quotable || has_escape(name) {
        value.push_str("; filename*=");
        value.push_str(&extended(name));
    }
    value
}

fn http_error(status: u16, message: &str) -> Error {
    let body = JsObject::new().with("statusCode", status).with("message", message);
    Error::http_with_body(FOREIGN_HTTP_ERROR, status, message, body)
}

/// The failure of a file system call as `send` reports it.
fn file_error(error: &std::io::Error, call: &str, path: &Path) -> Error {
    let (status, code, text) = match error.kind() {
        ErrorKind::NotFound => (404, "ENOENT", "no such file or directory"),
        ErrorKind::NotADirectory => (404, "ENOTDIR", "not a directory"),
        ErrorKind::InvalidFilename => (404, "ENAMETOOLONG", "name too long"),
        ErrorKind::PermissionDenied => (500, "EACCES", "permission denied"),
        _ => return http_error(500, &error.to_string()),
    };
    http_error(status, &format!("{code}: {text}, {call} '{}'", path.display())).with_code(code)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct ByteRange {
    start: f64,
    end: f64,
}

#[derive(Debug, PartialEq)]
enum Selection {
    Everything,
    Part(ByteRange),
    Unsatisfiable,
}

fn parse_range(range: &str, size: f64) -> Option<ByteRange> {
    let mut parts = range.split('-').map(parse_int_decimal);
    let (first, last) = (parts.next()?, parts.next().unwrap_or(f64::NAN));
    let (start, end) = match (first.is_nan(), last.is_nan()) {
        (true, _) => (size - last, size - 1.0),
        (false, true) => (first, size - 1.0),
        (false, false) => (first, last.min(size - 1.0)),
    };
    (start <= end && start >= 0.0).then_some(ByteRange { start, end })
}

/// `parseRange(size, header, { combine: true })`; anything but a single range selects the whole file.
fn select(header: &str, size: f64) -> Selection {
    let Some(ranges) = header.trim_start_matches(' ').strip_prefix("bytes=") else { return Selection::Everything };
    let mut ranges: Vec<_> = ranges.split(',').filter_map(|range| parse_range(range, size)).collect();
    ranges.sort_by(|a, b| a.start.total_cmp(&b.start));
    let Some((first, rest)) = ranges.split_first() else { return Selection::Unsatisfiable };
    let combined = rest.iter().try_fold(*first, |current, range| {
        (range.start <= current.end + 1.0).then(|| ByteRange { end: current.end.max(range.end), ..current })
    });
    combined.map_or(Selection::Everything, Selection::Part)
}

fn is_conditional(conditions: &Conditions) -> bool {
    [IF_MATCH, IF_UNMODIFIED_SINCE, IF_NONE_MATCH, IF_MODIFIED_SINCE]
        .iter()
        .any(|name| conditions.header(name).is_some())
}

fn http_date(text: &str) -> Option<JsDate> {
    parse_date(text, &Zone::utc())
}

fn fails_precondition(conditions: &Conditions, etag: &str, modified: Option<JsDate>) -> bool {
    if let Some(wanted) = conditions.header(&IF_MATCH) {
        return wanted != "*" && !lists_tag(&wanted, etag);
    }
    let unmodified_since = conditions.header(&IF_UNMODIFIED_SINCE).and_then(|since| http_date(&since));
    unmodified_since.is_some_and(|since| modified.is_none_or(|modified| modified > since))
}

fn is_range_fresh(conditions: &Conditions, etag: &str, modified: Option<JsDate>) -> bool {
    match conditions.header(&IF_RANGE) {
        None => true,
        Some(tag) if tag.contains('"') => tag.contains(etag),
        Some(date) => matches!((modified, http_date(&date)), (Some(modified), Some(date)) if modified <= date),
    }
}

pub(super) fn set(head: &mut Head, name: HeaderName, value: &str) -> Result<()> {
    let value = header_value(value)
        .ok_or_else(|| Error::type_error(format!("Invalid character in header content [\"{name}\"]")))?;
    head.headers.set(name, value);
    Ok(())
}

fn stream(file: File, length: u64) -> Body {
    let chunks = ReaderStream::with_capacity(file.take(length), CHUNK);
    StreamBody::new(chunks.map_ok(Frame::data)).boxed_unsync()
}

/// What the headers of a file and the conditions of a request depend on.
pub(super) struct Entity {
    pub size: u64,
    pub modified_ms: f64,
}

impl Entity {
    fn modified(&self) -> String {
        JsDate::from_f64(self.modified_ms).unwrap_or_default().to_utc_string()
    }

    fn etag(&self) -> String {
        format!("W/\"{:x}-{:x}\"", self.size, self.modified_ms as u64)
    }

    pub fn announce(&self, head: &mut Head) -> Result<()> {
        head.headers.set_static(ACCEPT_RANGES, "bytes");
        head.headers.set_static(CACHE_CONTROL, "public, max-age=0");
        set(head, LAST_MODIFIED, &self.modified())?;
        set(head, ETAG, &self.etag())
    }

    /// The first byte and the length of the part to send, or nothing when the client already has the file.
    pub fn select(&self, conditions: &Conditions, head: &mut Head) -> Result<Option<(u64, u64)>> {
        let (etag, modified, size) = (self.etag(), http_date(&self.modified()), self.size as f64);
        if is_conditional(conditions) {
            if fails_precondition(conditions, &etag, modified) {
                return Err(http_error(412, "Precondition Failed").with_class("PreconditionFailedError"));
            }
            if head.status.is_success() && conditions.matches_cached(&head.headers) {
                head.headers.remove(&[CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE]);
                head.status = StatusCode::NOT_MODIFIED;
                return Ok(None);
            }
        }
        let selection = match conditions.header(&RANGE) {
            Some(range) if is_range_fresh(conditions, &etag, modified) => select(&range, size),
            _ => Selection::Everything,
        };
        let range = match selection {
            Selection::Unsatisfiable => {
                let range = format!("bytes */{size}");
                set(head, CONTENT_RANGE, &range)?;
                return Err(http_error(416, "Range Not Satisfiable")
                    .with_class("RangeNotSatisfiableError")
                    .with_field("headers", JsObject::new().with("Content-Range", range)));
            }
            Selection::Part(range) => {
                head.status = StatusCode::PARTIAL_CONTENT;
                set(head, CONTENT_RANGE, &format!("bytes {}-{}/{size}", range.start, range.end))?;
                range
            }
            Selection::Everything => ByteRange { start: 0.0, end: size - 1.0 },
        };
        let length = (range.end - range.start + 1.0) as u64;
        head.headers.set(CONTENT_LENGTH, HeaderValue::from(length));
        Ok(Some((range.start as u64, length)))
    }
}

pub(super) async fn send(conditions: &Conditions, head: &mut Head, download: FileDownload) -> Result<Body> {
    let path = &download.path;
    let metadata = tokio::fs::metadata(path).await.map_err(|error| file_error(&error, "stat", path))?;
    if metadata.is_dir() {
        let target = format!("Cannot {} {}", conditions.method, conditions.target);
        return Err(Error::not_found(target));
    }
    let since_epoch = metadata.modified().ok().and_then(|modified| modified.duration_since(UNIX_EPOCH).ok());
    let since_epoch = since_epoch.unwrap_or_default();
    let modified_ms = round(since_epoch.as_secs() as f64 * 1000.0 + f64::from(since_epoch.subsec_nanos()) / 1e6);
    let entity = Entity { size: metadata.len(), modified_ms };

    set(head, CONTENT_DISPOSITION, &content_disposition(&download.filename))?;
    set(head, CONTENT_TYPE, &download.content_type)?;
    entity.announce(head)?;
    let Some((start, length)) = entity.select(conditions, head)? else { return Ok(empty()) };
    if conditions.method == Method::HEAD {
        return Ok(empty());
    }
    let opened = File::open(path).await;
    let mut file = opened.map_err(|error| file_error(&error, "open", path))?;
    let seeked = file.seek(SeekFrom::Start(start)).await;
    seeked.map_err(|error| file_error(&error, "read", path))?;
    Ok(stream(file, length))
}
