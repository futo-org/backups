use bytes::Bytes;
use component::{Error, HttpRequest, Result};
use js_compat::urls::JsUrl;

use super::errors::{invalid_argument, invalid_url, not_supported};
use super::headers::{HeadersList, check_bytes, from_record};
use super::parser::is_token;

pub struct Fetch {
    pub method: String,
    pub url: JsUrl,
    pub headers: HeadersList,
    pub body: Option<Bytes>,
}

impl Fetch {
    pub fn new(request: &HttpRequest) -> Result<Self> {
        check_bytes(&request.headers)?;
        let input = &request.url;
        let url = JsUrl::parse(input).map_err(|_| {
            Error::type_error(format!("Failed to parse URL from {input}")).with_cause(invalid_url(input, None))
        })?;
        if has_credentials(&url) {
            let message = format!("Request cannot be constructed from a URL that includes credentials: {input}");
            return Err(Error::type_error(message));
        }
        let method = normalized(request.method)?;
        let mut headers = from_record(&request.headers)?;
        if request.body.is_some() && matches!(&*method, "GET" | "HEAD") {
            return Err(Error::type_error("Request with GET/HEAD method cannot have body."));
        }
        if request.body.as_ref().is_some_and(|body| std::str::from_utf8(body).is_ok()) {
            headers.append_missing("content-type", "text/plain;charset=UTF-8");
        }
        headers.append_missing("accept", "*/*");
        headers.append_missing("accept-language", "*");
        Ok(Self { method, url, headers, body: request.body.clone() })
    }

    /// The headers of one hop: `httpNetworkOrCacheFetch` works on a copy of the request.
    fn hop_headers(&self) -> HeadersList {
        let mut headers = self.headers.clone();
        let length = match &self.body {
            Some(body) => Some(body.len().to_string()),
            None => matches!(&*self.method, "POST" | "PUT").then(|| "0".to_owned()),
        };
        if let Some(length) = length {
            headers.append_missing("content-length", &length);
        }
        headers.set("sec-fetch-mode", "cors");
        headers.append_missing("user-agent", "node");
        let conditions = ["if-modified-since", "if-none-match", "if-unmodified-since", "if-match", "if-range"];
        if conditions.iter().any(|name| headers.contains(name)) {
            headers.append_missing("pragma", "no-cache");
            headers.append_missing("cache-control", "no-cache");
        }
        if headers.contains("range") {
            headers.append("accept-encoding", "identity");
        }
        let is_secure = self.url.protocol() == "https:";
        headers.append_missing("accept-encoding", if is_secure { "br, gzip, deflate, zstd" } else { "gzip, deflate" });
        headers.delete("host");
        headers
    }

    pub fn redirect(&mut self, status: u16, target: JsUrl) {
        let is_get = matches!(&*self.method, "GET" | "HEAD");
        if (matches!(status, 301 | 302) && self.method == "POST") || (status == 303 && !is_get) {
            "GET".clone_into(&mut self.method);
            self.body = None;
            for name in ["content-encoding", "content-language", "content-location", "content-type", "content-length"] {
                self.headers.delete(name);
            }
        }
        if self.url.origin() != target.origin() {
            for name in ["authorization", "proxy-authorization", "cookie", "host"] {
                self.headers.delete(name);
            }
        }
        self.url = target;
    }

    pub fn wire(&self) -> Result<Wire> {
        let (path, end) = (self.url.pathname(), self.url.href().len() - self.url.hash().len());
        let has_bare_mark = self.url.search().is_empty() && self.url.href()[..end].ends_with('?');
        let mut wire = Wire {
            path: format!("{path}{}{}", self.url.search(), if has_bare_mark { "?" } else { "" }),
            host: self.url.host().to_owned(),
            method: self.method.clone(),
            headers: Vec::new(),
            is_secure: self.url.protocol() == "https:",
            declared_length: None,
            asks_to_close: false,
            body: self.body.clone().unwrap_or_default(),
        };
        for (name, value) in self.hop_headers().entries() {
            wire.push(name, value)?;
        }
        Ok(wire)
    }
}

pub fn has_credentials(url: &JsUrl) -> bool {
    !url.username().is_empty() || !url.password().is_empty()
}

const NORMALIZED: [&str; 7] = ["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT", "QUERY"];
const FORBIDDEN: [&str; 3] = ["CONNECT", "TRACE", "TRACK"];

fn normalized(method: &str) -> Result<String> {
    if method.is_empty() || !method.bytes().all(is_token) {
        return Err(Error::type_error(format!("'{method}' is not a valid HTTP method.")));
    }
    let upper = method.to_ascii_uppercase();
    if FORBIDDEN.contains(&&*upper) {
        return Err(Error::type_error(format!("'{method}' HTTP method is unsupported.")));
    }
    Ok(if NORMALIZED.contains(&&*upper) { upper } else { method.to_owned() })
}

/// The request undici's dispatcher writes, whose checks fail the fetch rather than its arguments.
#[derive(Clone)]
pub struct Wire {
    pub method: String,
    pub path: String,
    pub host: String,
    pub headers: Vec<(String, String)>,
    pub body: Bytes,
    pub is_secure: bool,
    declared_length: Option<f64>,
    asks_to_close: bool,
}

impl Wire {
    fn push(&mut self, name: String, value: String) -> Result<()> {
        if value.contains(|character: char| character != '\t' && character.is_control() && character < '\u{80}') {
            return Err(invalid_argument(format!("invalid {name} header")));
        }
        match &*name.to_ascii_lowercase() {
            "content-length" => {
                let is_number = !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit());
                let length = value.parse().ok().filter(|_| is_number);
                self.declared_length = Some(length.ok_or_else(|| invalid_argument("invalid content-length header"))?);
            }
            lower @ ("transfer-encoding" | "keep-alive" | "upgrade") => {
                return Err(invalid_argument(format!("invalid {lower} header")));
            }
            "connection" => {
                let value = value.to_ascii_lowercase();
                for token in value.split(',').map(js_compat::trim) {
                    if token.is_empty() || !token.bytes().all(is_token) {
                        return Err(invalid_argument("invalid connection header"));
                    }
                    self.asks_to_close |= token == "close";
                }
            }
            "expect" => return Err(not_supported("expect header not supported")),
            _ => self.headers.push((name, value)),
        }
        Ok(())
    }

    fn expects_payload(&self) -> bool {
        matches!(&*self.method, "PUT" | "POST" | "PATCH" | "QUERY" | "PROPFIND" | "PROPPATCH")
    }

    pub fn sends_length(&self) -> bool {
        !self.body.is_empty() || self.expects_payload()
    }

    pub fn is_head(&self) -> bool {
        self.method == "HEAD"
    }

    /// Whether the connection serves nothing after this request.
    pub fn is_last(&self) -> bool {
        self.is_head() || self.asks_to_close || !(self.body.is_empty() || self.expects_payload())
    }

    /// With a declared length that is not that of the body, fetch never settles.
    pub fn never_settles(&self, has_body: bool) -> bool {
        has_body && self.declared_length.is_some_and(|declared| declared != self.body.len() as f64)
    }

    pub fn head(&self) -> Vec<u8> {
        let connection = if self.is_head() || self.asks_to_close { "close" } else { "keep-alive" };
        let start =
            format!("{} {} HTTP/1.1\r\nhost: {}\r\nconnection: {connection}\r\n", self.method, self.path, self.host);
        let mut head = start.into_bytes();
        for (name, value) in &self.headers {
            head.extend_from_slice(name.as_bytes());
            head.extend_from_slice(b": ");
            head.extend(latin1(value));
            head.extend_from_slice(b"\r\n");
        }
        if self.sends_length() {
            head.extend_from_slice(format!("content-length: {}\r\n", self.body.len()).as_bytes());
        }
        head.extend_from_slice(b"\r\n");
        head
    }
}

pub fn latin1(value: &str) -> impl Iterator<Item = u8> + '_ {
    value.chars().map(|character| character as u8)
}
