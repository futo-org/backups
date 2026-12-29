use std::borrow::Cow;

use http::HeaderMap;
use http::header::{
    AGE, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, COOKIE, ETAG, EXPIRES, FROM, HOST, HeaderName, HeaderValue,
    IF_MODIFIED_SINCE, IF_UNMODIFIED_SINCE, LAST_MODIFIED, LOCATION, MAX_FORWARDS, PROXY_AUTHORIZATION, REFERER,
    RETRY_AFTER, SERVER, USER_AGENT,
};

const FIRST_WINS: [HeaderName; 18] = [
    AGE,
    AUTHORIZATION,
    CONTENT_LENGTH,
    CONTENT_TYPE,
    ETAG,
    EXPIRES,
    FROM,
    HOST,
    IF_MODIFIED_SINCE,
    IF_UNMODIFIED_SINCE,
    LAST_MODIFIED,
    LOCATION,
    MAX_FORWARDS,
    PROXY_AUTHORIZATION,
    REFERER,
    RETRY_AFTER,
    SERVER,
    USER_AGENT,
];

/// `node:http` decodes the request head as latin1.
pub fn latin1(bytes: &[u8]) -> Cow<'_, str> {
    match std::str::from_utf8(bytes) {
        Ok(text) if text.is_ascii() => Cow::Borrowed(text),
        _ => Cow::Owned(bytes.iter().copied().map(char::from).collect()),
    }
}

/// A header value written the way `node:http` writes one: latin1, so a character outside it is an error there.
pub fn header_value(text: &str) -> Option<HeaderValue> {
    if text.is_ascii() {
        return HeaderValue::from_str(text).ok();
    }
    let bytes: Option<Vec<u8>> = text.chars().map(|character| u8::try_from(character).ok()).collect();
    HeaderValue::from_bytes(&bytes?).ok()
}

/// `request.headers[name]`: repeated headers are joined, except those that make sense only once.
pub fn joined<'a>(headers: &'a HeaderMap, name: &HeaderName) -> Option<Cow<'a, str>> {
    let mut values = headers.get_all(name).iter();
    let first = latin1(values.next()?.as_bytes());
    if FIRST_WINS.contains(name) {
        return Some(first);
    }
    let separator = if *name == COOKIE { "; " } else { ", " };
    Some(values.fold(first, |joined, value| Cow::Owned(joined.into_owned() + separator + &latin1(value.as_bytes()))))
}

pub fn escape_html(text: &str) -> Cow<'_, str> {
    if !text.contains(['"', '&', '\'', '<', '>']) {
        return Cow::Borrowed(text);
    }
    let mut escaped = String::with_capacity(text.len() + 16);
    for character in text.chars() {
        match character {
            '"' => escaped.push_str("&quot;"),
            '&' => escaped.push_str("&amp;"),
            '\'' => escaped.push_str("&#39;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            character => escaped.push(character),
        }
    }
    Cow::Owned(escaped)
}
