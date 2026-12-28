use js_compat::JsDate;

use crate::js;

pub const CONTROL_CHARACTER_MESSAGE: &str = "Must not contain control characters";

pub fn iso_datetime_to_date(text: &str) -> Option<JsDate> {
    js::parse_iso_datetime(text)
}

pub fn single_line_text(text: &str) -> Result<&str, &'static str> {
    let trimmed = js::trim(text);
    if trimmed.contains(char::is_control) { Err(CONTROL_CHARACTER_MESSAGE) } else { Ok(trimmed) }
}
