use component::{Error, Result};
use js_compat::JsDate;
use js_compat::uri::{decode_uri_component, encode_uri_component};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SameSite {
    Strict,
    Lax,
    None,
}

#[derive(Clone, Debug, Default)]
pub struct CookieOptions {
    pub max_age_ms: Option<f64>,
    pub path: Option<String>,
    pub http_only: bool,
    pub secure: bool,
    pub same_site: Option<SameSite>,
}

fn is_cookie_name(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_graphic() && !br#"()<>@,;:\"/[]?={}"#.contains(&byte))
}

/// `Set-Cookie` as Express writes it. `now` is `Date.now()`.
pub fn set_cookie(name: &str, value: &str, options: &CookieOptions, now: JsDate) -> Result<String> {
    if !is_cookie_name(name) {
        return Err(Error::type_error("argument name is invalid"));
    }
    let mut cookie = format!("{name}={}", encode_uri_component(value));
    if let Some(max_age) = options.max_age_ms {
        cookie.push_str(&format!("; Max-Age={}", js_compat::number_to_string((max_age / 1000.0).floor())));
    }
    cookie.push_str("; Path=");
    cookie.push_str(options.path.as_deref().unwrap_or("/"));
    if let Some(expires) = options.max_age_ms.and_then(|max_age| JsDate::from_f64(now.millis() as f64 + max_age)) {
        cookie.push_str("; Expires=");
        cookie.push_str(&expires.to_utc_string());
    }
    if options.http_only {
        cookie.push_str("; HttpOnly");
    }
    if options.secure {
        cookie.push_str("; Secure");
    }
    cookie.push_str(match options.same_site {
        Some(SameSite::Strict) => "; SameSite=Strict",
        Some(SameSite::Lax) => "; SameSite=Lax",
        Some(SameSite::None) => "; SameSite=None",
        None => "",
    });
    Ok(cookie)
}

pub fn clear_cookie(name: &str) -> String {
    format!("{name}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT")
}

/// `parse(header)[name]` of the `cookie` package: the first cookie of that name, percent-decoded if it can be.
pub fn find_cookie(header: &str, name: &str) -> Option<String> {
    let pairs = header.split(';').filter_map(|pair| pair.split_once('='));
    let blank = |character: char| character == ' ' || character == '\t';
    let (_, value) =
        pairs.map(|(key, value)| (key.trim_matches(blank), value.trim_matches(blank))).find(|(key, _)| *key == name)?;
    Some(decode_uri_component(value).map_or_else(|_| value.to_owned(), |value| value.into_owned()))
}
