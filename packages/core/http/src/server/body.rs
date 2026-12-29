use std::borrow::Cow;
use std::time::Duration;

use bytes::Bytes;
use component::Error;
use http::HeaderMap;
use http::header::{CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_TYPE, EXPECT, TRANSFER_ENCODING};
use http_body_util::BodyExt;
use hyper::body::{Body, Incoming};
use js_compat::qs::{QsCharset, QsError, parse_urlencoded_body};
use js_compat::zlib::{self, Corrupt, InflateError, Inflater};
use js_compat::{JsObject, JsValue, json_parse_body};
use tokio::time::timeout;

use super::connection::KEEP_ALIVE_TIMEOUT;
use super::content_type;
use super::text::{joined, latin1};

const LIMIT: usize = 100 * 1024;
/// `node:http` gives a request this long to arrive.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
/// Closing while the client still sends would reset the connection before it has read the answer.
const LINGER: Duration = Duration::from_secs(1);

#[derive(Default)]
pub struct ParsedBody {
    pub value: JsValue,
    pub raw: Option<Bytes>,
}

pub enum BodyError {
    Rejected(Error),
    /// The message framing is broken, so nothing more can be read from the connection.
    Broken,
    TimedOut,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Json,
    UrlEncoded,
}

/// Unlike the exceptions of Nest, what `http-errors` makes counts as unexpected for an exception filter.
pub const FOREIGN_HTTP_ERROR: &str = "HttpError";

fn http_error(status: u16, message: impl Into<String>) -> Error {
    let message = message.into();
    let body = JsObject::new().with("statusCode", status).with("message", message.as_str());
    Error::http_with_body(FOREIGN_HTTP_ERROR, status, message, body)
}

fn too_large() -> Error {
    http_error(413, "request entity too large").with_class("PayloadTooLargeError")
}

fn declared_too_large(length: usize) -> Error {
    too_large()
        .with_field("expected", length as f64)
        .with_field("length", length as f64)
        .with_field("limit", LIMIT as f64)
        .with_field("type", "entity.too.large")
}

fn received_too_large(received: usize) -> Error {
    too_large()
        .with_field("limit", LIMIT as f64)
        .with_field("received", received as f64)
        .with_field("type", "entity.too.large")
}

fn unsupported_charset(charset: &str) -> Error {
    http_error(415, format!("unsupported charset \"{}\"", charset.to_uppercase()))
        .with_class("UnsupportedMediaTypeError")
        .with_field("charset", charset)
        .with_field("type", "charset.unsupported")
}

fn unsupported_encoding(encoding: &str) -> Error {
    http_error(415, format!("unsupported content encoding \"{encoding}\""))
        .with_class("UnsupportedMediaTypeError")
        .with_field("encoding", encoding)
        .with_field("type", "encoding.unsupported")
}

fn corrupt(corrupt: Corrupt) -> Error {
    http_error(400, corrupt.message)
        .with_class("Error")
        .with_field("errno", corrupt.errno)
        .with_field("code", corrupt.code)
        .with_field("expose", true)
        .with_field("statusCode", 400_u16)
        .with_field("status", 400_u16)
}

fn unparsable(error: QsError, text: &str) -> Error {
    let class = if error.status() == 413 { "PayloadTooLargeError" } else { "BadRequestError" };
    http_error(error.status(), error.message())
        .with_class(class)
        .with_field("type", error.kind())
        .with_field("body", text)
}

fn decode_utf8(bytes: &[u8]) -> Cow<'_, str> {
    String::from_utf8_lossy(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
}

fn decode_utf16(bytes: &[u8], read: fn([u8; 2]) -> u16) -> Cow<'_, str> {
    let units = bytes.as_chunks().0.iter().map(|pair| read(*pair));
    let text: String = char::decode_utf16(units).map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER)).collect();
    Cow::Owned(text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(text))
}

/// `iconv-lite` guesses the byte order of plain `utf-16` from the mark, else from where the zero bytes are.
fn is_big_endian(bytes: &[u8]) -> bool {
    match bytes {
        [0xff, 0xfe, ..] => false,
        [0xfe, 0xff, ..] => true,
        _ => {
            let pairs = || bytes.as_chunks::<2>().0.iter().take(100);
            let big = pairs().filter(|pair| pair[0] == 0 && pair[1] != 0).count();
            big > pairs().filter(|pair| pair[0] != 0 && pair[1] == 0).count()
        }
    }
}

#[derive(Clone, Copy)]
enum Charset {
    Utf8,
    Latin1,
    Utf16,
    Utf16Le,
    Utf16Be,
}

impl Charset {
    /// `iconv-lite` ignores punctuation and a year at the end, so `utf-_8:2000` is fine.
    fn find(name: &str) -> Option<Self> {
        let is_year = |year: &&str| year.len() == 4 && year.bytes().all(|byte| byte.is_ascii_digit());
        let name = name.rsplit_once(':').filter(|(_, year)| is_year(year)).map_or(name, |(name, _)| name);
        let letters: String = name.chars().filter(char::is_ascii_alphanumeric).collect();
        Some(match &*letters {
            "utf8" => Self::Utf8,
            "iso88591" => Self::Latin1,
            "utf16" => Self::Utf16,
            "utf16le" => Self::Utf16Le,
            "utf16be" => Self::Utf16Be,
            _ => return None,
        })
    }

    fn decode(self, bytes: &[u8]) -> Cow<'_, str> {
        match self {
            Self::Utf8 => decode_utf8(bytes),
            Self::Latin1 => latin1(bytes),
            Self::Utf16Be => decode_utf16(bytes, u16::from_be_bytes),
            Self::Utf16 if is_big_endian(bytes) => decode_utf16(bytes, u16::from_be_bytes),
            Self::Utf16 | Self::Utf16Le => decode_utf16(bytes, u16::from_le_bytes),
        }
    }
}

fn parse(text: &str, format: Format, charset: Charset) -> Result<JsValue, Error> {
    match format {
        Format::Json => {
            json_parse_body(text).map_err(|error| Error::bad_request(error.message).with_class("SyntaxError"))
        }
        Format::UrlEncoded => {
            let charset = if matches!(charset, Charset::Latin1) { QsCharset::Latin1 } else { QsCharset::Utf8 };
            let body = parse_urlencoded_body(text, charset);
            body.map(JsValue::from).map_err(|error| unparsable(error, text))
        }
    }
}

async fn next_chunk(body: &mut Incoming) -> Result<Option<Bytes>, BodyError> {
    while let Some(frame) = body.frame().await {
        if let Ok(data) = frame.map_err(|_| BodyError::Broken)?.into_data() {
            return Ok(Some(data));
        }
    }
    Ok(None)
}

async fn drain(body: &mut Incoming) {
    while let Some(Ok(_)) = body.frame().await {}
}

/// Reads on so that the connection can carry the next request, unless the client stalls: hyper then closes it.
pub async fn discard(mut body: Incoming, is_persistent: bool) {
    let (pause, patience) = if is_persistent { (KEEP_ALIVE_TIMEOUT, REQUEST_TIMEOUT) } else { (LINGER, LINGER) };
    let discarding = async { while let Ok(Some(Ok(_))) = timeout(pause, body.frame()).await {} };
    drop(timeout(patience, discarding).await);
}

async fn read_plain(body: &mut Incoming, length: Option<usize>) -> Result<Bytes, BodyError> {
    let Some(first) = next_chunk(body).await? else { return Ok(Bytes::new()) };
    if Some(first.len()) == length {
        return Ok(first);
    }
    let mut bytes = Vec::with_capacity(length.unwrap_or(first.len()));
    bytes.extend_from_slice(&first);
    while bytes.len() <= LIMIT {
        match next_chunk(body).await? {
            Some(chunk) => bytes.extend_from_slice(&chunk),
            None => return Ok(bytes.into()),
        }
    }
    Err(BodyError::Rejected(received_too_large(bytes.len())))
}

async fn read_inflated(body: &mut Incoming, mut inflater: Box<Inflater>) -> Result<Bytes, BodyError> {
    let failed = |error| {
        BodyError::Rejected(match error {
            InflateError::TooLarge(received) => received_too_large(received),
            InflateError::Corrupt(error) => corrupt(error),
        })
    };
    while let Some(chunk) = next_chunk(body).await? {
        inflater.push(&chunk).map_err(failed)?;
    }
    inflater.finish().map(Bytes::from).map_err(failed)
}

enum Source {
    Plain(Option<usize>),
    Inflated(Box<Inflater>),
}

impl Source {
    fn new(headers: &HeaderMap) -> Result<Self, Error> {
        let encoding = joined(headers, &CONTENT_ENCODING).unwrap_or_default().to_lowercase();
        if matches!(&*encoding, "" | "identity") {
            let length = headers.get(CONTENT_LENGTH).and_then(|length| length.to_str().ok()?.parse().ok());
            return Ok(Self::Plain(length));
        }
        let format = match &*encoding {
            "deflate" => zlib::Format::Zlib,
            "gzip" => zlib::Format::Gzip,
            "br" => zlib::Format::Brotli,
            _ => return Err(unsupported_encoding(&encoding)),
        };
        Ok(Self::Inflated(Box::new(Inflater::new(format, LIMIT))))
    }

    fn excessive_length(&self) -> Option<usize> {
        if let Self::Plain(length) = self { length.filter(|length| *length > LIMIT) } else { None }
    }

    async fn read(self, body: &mut Incoming) -> Result<Bytes, BodyError> {
        if let Some(length) = self.excessive_length() {
            return Err(BodyError::Rejected(declared_too_large(length)));
        }
        match self {
            Self::Plain(length) => read_plain(body, length).await,
            Self::Inflated(inflater) => read_inflated(body, inflater).await,
        }
    }
}

async fn read_and_parse(
    body: &mut Incoming,
    headers: &HeaderMap,
    keeps_raw: bool,
) -> Result<Option<ParsedBody>, BodyError> {
    if !headers.contains_key(TRANSFER_ENCODING) && !headers.contains_key(CONTENT_LENGTH) {
        return Ok(None);
    }
    let Some(content_type) = joined(headers, &CONTENT_TYPE).and_then(|header| content_type::parse(&header)) else {
        return Ok(None);
    };
    let format = match &*content_type.media_type {
        "application/json" => Format::Json,
        "application/x-www-form-urlencoded" => Format::UrlEncoded,
        _ => return Ok(None),
    };
    let charset = content_type.charset();
    let charset = charset.as_deref().unwrap_or("utf-8");
    let is_accepted = match format {
        Format::Json => charset.starts_with("utf-"),
        Format::UrlEncoded => matches!(charset, "utf-8" | "iso-8859-1"),
    };
    if !is_accepted {
        return Err(BodyError::Rejected(unsupported_charset(charset)));
    }
    let source = Source::new(headers).map_err(BodyError::Rejected)?;
    // `body-parser` looks the charset up first only if it has to keep the raw body.
    if let Some(length) = source.excessive_length().filter(|_| !keeps_raw) {
        drain(body).await;
        return Err(BodyError::Rejected(declared_too_large(length)));
    }
    let charset = Charset::find(charset).ok_or_else(|| BodyError::Rejected(unsupported_charset(charset)))?;
    let bytes = match source.read(body).await {
        Err(error @ BodyError::Rejected(_)) => {
            drain(body).await;
            return Err(error);
        }
        read => read?,
    };
    let value = parse(&charset.decode(&bytes), format, charset).map_err(BodyError::Rejected)?;
    Ok(Some(ParsedBody { value, raw: keeps_raw.then_some(bytes) }))
}

/// Makes hyper send `100 Continue`, which `node:http` does even if nobody reads the body.
async fn request_body(body: &mut Incoming) {
    let _ = futures::poll!(body.frame());
    tokio::task::yield_now().await;
}

/// The json and urlencoded parsers Nest installs.
pub async fn parse_body(
    mut body: Incoming,
    headers: &HeaderMap,
    keeps_raw: bool,
    is_persistent: bool,
) -> Result<ParsedBody, BodyError> {
    let parsed = timeout(REQUEST_TIMEOUT, read_and_parse(&mut body, headers, keeps_raw)).await;
    let parsed = parsed.unwrap_or(Err(BodyError::TimedOut));
    if !body.is_end_stream() && matches!(parsed, Ok(_) | Err(BodyError::Rejected(_))) {
        if headers.contains_key(EXPECT) {
            request_body(&mut body).await;
        }
        tokio::spawn(discard(body, is_persistent));
    }
    parsed.map(Option::unwrap_or_default)
}
