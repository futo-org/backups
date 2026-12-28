use component::{Error, Model, Result, js_function};
use js_compat::numbers::parse_int;

use crate::dto::api::pagination::DEFAULT_PAGE_SIZE;

#[derive(Clone, Debug, Model, PartialEq)]
pub struct CursorPage<T> {
    pub items: Vec<T>,
    pub next_cursor: Option<String>,
}

#[js_function]
pub fn resolve_limit(limit: Option<&str>) -> f64 {
    limit.filter(|limit| !limit.is_empty()).map_or(DEFAULT_PAGE_SIZE, parse_int)
}

/// `limit=0` passes validation, and then the TypeScript reads `cursor_field` of an item that does not exist.
pub fn to_cursor_page<T>(
    mut rows: Vec<T>,
    limit: f64,
    cursor_field: &str,
    get_cursor: impl Fn(&T) -> String,
) -> Result<CursorPage<T>> {
    if rows.len() as f64 <= limit {
        return Ok(CursorPage { items: rows, next_cursor: None });
    }
    rows.truncate(limit as usize);
    let missing = || Error::type_error(format!("Cannot read properties of undefined (reading '{cursor_field}')"));
    let next_cursor = Some(get_cursor(rows.last().ok_or_else(missing)?));
    Ok(CursorPage { items: rows, next_cursor })
}
