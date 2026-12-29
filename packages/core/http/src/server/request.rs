use std::borrow::Cow;
use std::net::IpAddr;
use std::sync::Arc;

use bytes::Bytes;
use http::header::{COOKIE, HeaderName};
use http::{Extensions, HeaderMap, Method};
use js_compat::{JsObject, JsValue};

use super::cookie::find_cookie;
use super::head::ResponseHead;
use super::text::joined;

const FORWARDED_FOR: HeaderName = HeaderName::from_static("x-forwarded-for");
pub struct Request {
    pub method: Method,
    pub target: String,
    pub path: String,
    pub params: JsObject,
    pub query: JsObject,
    /// Undefined unless the content type is JSON or urlencoded.
    pub body: JsValue,
    pub raw_body: Option<Bytes>,
    pub headers: Arc<HeaderMap>,
    pub remote_address: IpAddr,
    pub response: ResponseHead,
    pub extensions: Extensions,
}

impl Request {
    pub fn header(&self, name: &HeaderName) -> Option<Cow<'_, str>> {
        joined(&self.headers, name)
    }

    pub fn cookie(&self, name: &str) -> Option<String> {
        find_cookie(&self.header(&COOKIE)?, name)
    }

    /// The last `X-Forwarded-For` entry, else the address of the peer.
    pub fn client_ip(&self) -> String {
        let forwarded = self.header(&FORWARDED_FOR);
        let last = forwarded.as_deref().and_then(|header| header.rsplit(',').next()).map(js_compat::trim);
        last.filter(|ip| !ip.is_empty()).map_or_else(|| self.remote_address.to_string(), str::to_owned)
    }
}
