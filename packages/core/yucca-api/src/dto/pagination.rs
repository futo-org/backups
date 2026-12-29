use component::Model;
use http_server::schema::{Schema, Zod, string, uuid};
use js_compat::JsObject;

pub const DEFAULT_PAGE_SIZE: f64 = 50.0;

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct CursorPaginationDto {
    #[model(optional)]
    #[zod(cursor_schema())]
    pub cursor: Option<String>,
    #[model(optional)]
    #[zod(limit_schema())]
    pub limit: Option<String>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
#[zod(id = "SortOrder")]
pub enum SortOrder {
    Asc,
    Desc,
}

pub(crate) fn cursor_schema() -> Schema {
    uuid().optional()
}

pub(crate) fn limit_schema() -> Schema {
    string().regex(r"^\d+$", "").optional().meta(JsObject::new().with("default", DEFAULT_PAGE_SIZE))
}
