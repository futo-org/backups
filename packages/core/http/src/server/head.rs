use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use component::{Error, Result};
use http::header::{CONTENT_TYPE, HeaderName, HeaderValue, SET_COOKIE};
use http::{HeaderMap, StatusCode};
use js_compat::JsDate;

use super::cookie::{CookieOptions, clear_cookie, set_cookie};
use super::text::header_value;

/// Headers in the order they are first set, which a `HeaderMap` loses on removal.
#[derive(Clone, Debug, Default)]
pub(super) struct HeaderList(Vec<(HeaderName, HeaderValue)>);

impl HeaderList {
    pub fn get(&self, name: &HeaderName) -> Option<&HeaderValue> {
        self.0.iter().find(|(known, _)| known == name).map(|(_, value)| value)
    }

    pub fn contains(&self, name: &HeaderName) -> bool {
        self.get(name).is_some()
    }

    pub fn set(&mut self, name: HeaderName, value: HeaderValue) {
        match self.0.iter_mut().find(|(known, _)| *known == name) {
            Some((_, current)) => *current = value,
            None => self.0.push((name, value)),
        }
    }

    pub fn set_static(&mut self, name: HeaderName, value: &'static str) {
        self.set(name, HeaderValue::from_static(value));
    }

    pub fn append(&mut self, name: HeaderName, value: HeaderValue) {
        self.0.push((name, value));
    }

    pub fn remove(&mut self, names: &[HeaderName]) {
        self.0.retain(|(name, _)| !names.contains(name));
    }

    pub fn into_map(self) -> HeaderMap {
        let mut map = HeaderMap::with_capacity(self.0.len() + 4);
        for (name, value) in self.0 {
            map.append(name, value);
        }
        map
    }
}

#[derive(Clone, Debug)]
pub(super) struct Head {
    pub status: StatusCode,
    pub headers: HeaderList,
}

/// The status and headers of the response being prepared. What a handler sets here also applies when it then fails,
/// like Express's `response`.
#[derive(Clone, Debug)]
pub struct ResponseHead(Arc<Mutex<Head>>);

impl ResponseHead {
    pub(super) fn new(head: Head) -> Self {
        Self(Arc::new(Mutex::new(head)))
    }

    pub(super) fn prepare(&self, status: u16, headers: &[(HeaderName, HeaderValue)]) {
        self.set_status(status);
        let mut head = self.lock();
        for (name, value) in headers {
            head.headers.set(name.clone(), value.clone());
        }
    }

    pub(super) fn snapshot(&self) -> Head {
        self.lock().clone()
    }

    fn lock(&self) -> MutexGuard<'_, Head> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn status(&self) -> u16 {
        self.lock().status.as_u16()
    }

    /// Panics when `status` is not between 100 and 999.
    pub fn set_status(&self, status: u16) {
        self.lock().status = StatusCode::from_u16(status).expect("a valid status code");
    }

    pub fn set_header(&self, name: HeaderName, value: &str) -> Result<()> {
        let value = checked(&name, value)?;
        self.lock().headers.set(name, value);
        Ok(())
    }

    pub fn append_header(&self, name: HeaderName, value: &str) -> Result<()> {
        let value = checked(&name, value)?;
        self.lock().headers.append(name, value);
        Ok(())
    }

    /// `now` is what `Date.now()` answers; it dates `Expires`.
    pub fn set_cookie(&self, name: &str, value: &str, options: &CookieOptions, now: JsDate) -> Result<()> {
        self.append_header(SET_COOKIE, &set_cookie(name, value, options, now)?)
    }

    pub fn clear_cookie(&self, name: &str) {
        let value = HeaderValue::from_str(&clear_cookie(name)).expect("a valid cookie name");
        self.lock().headers.append(SET_COOKIE, value);
    }
}

fn checked(name: &HeaderName, value: &str) -> Result<HeaderValue> {
    let invalid = || Error::type_error(format!("Invalid character in header content [\"{name}\"]"));
    header_value(value).ok_or_else(|| invalid().with_code("ERR_INVALID_CHAR"))
}

pub(super) fn is_json(headers: &HeaderList) -> bool {
    let media_type =
        |value: &HeaderValue| value.to_str().ok()?.split(';').next().map(|kind| kind.trim().to_lowercase());
    headers
        .get(&CONTENT_TYPE)
        .and_then(media_type)
        .is_none_or(|kind| kind.starts_with("application/json") || kind.ends_with("+json"))
}
