use component::Model;
use http_server::schema::{Schema, enumeration, object, string, uuid};
use js_compat::JsObject;

pub const DEFAULT_PAGE_SIZE: f64 = 50.0;

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct CursorPaginationDto {
    #[model(optional)]
    pub cursor: Option<String>,
    #[model(optional)]
    pub limit: Option<String>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum SortOrder {
    Asc,
    Desc,
}

pub(crate) fn limit_schema() -> Schema {
    string().regex(r"^\d+$", "").optional().meta(JsObject::new().with("default", DEFAULT_PAGE_SIZE))
}

pub fn cursor_pagination_schema() -> Schema {
    object([("cursor", uuid().optional()), ("limit", limit_schema())]).id("CursorPaginationDto")
}

pub fn sort_order_schema() -> Schema {
    enumeration(SortOrder::VALUES.iter().map(SortOrder::as_str)).id("SortOrder")
}
