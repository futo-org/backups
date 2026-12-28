use http_server::schema::{Schema, iso_datetime_offset, object};

use crate::dto::pagination::limit_schema;
pub use crate::dto::pagination::{CursorPaginationDto, DEFAULT_PAGE_SIZE};

pub fn cursor_pagination_schema() -> Schema {
    object([("cursor", iso_datetime_offset().optional()), ("limit", limit_schema())]).id("CursorPaginationDto")
}
