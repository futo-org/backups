use component::Model;
use http_server::schema::{Zod, iso_datetime_offset};

pub use crate::dto::pagination::DEFAULT_PAGE_SIZE;
use crate::dto::pagination::limit_schema;

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct CursorPaginationDto {
    #[model(optional)]
    #[zod(iso_datetime_offset().optional())]
    pub cursor: Option<String>,
    #[model(optional)]
    #[zod(limit_schema())]
    pub limit: Option<String>,
}
