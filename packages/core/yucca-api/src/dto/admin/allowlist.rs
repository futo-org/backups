use component::Model;
use http_server::schema::{Zod, array, email, int};
use js_compat::JsDate;

use crate::dto::pagination::{cursor_schema, limit_schema};

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AllowlistEntryDto {
    pub id: String,
    pub email: Option<String>,
    pub invite_code: String,
    pub invited: bool,
    pub invite_used: bool,
    pub invite_used_at: Option<JsDate>,
    pub invite_email_sent_at: Option<JsDate>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct AllowlistListQueryDto {
    #[model(optional)]
    #[zod(cursor_schema())]
    pub cursor: Option<String>,
    #[model(optional)]
    #[zod(limit_schema())]
    pub limit: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AllowlistListResponseDto {
    pub items: Vec<AllowlistEntryDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AllowlistAddRequestDto {
    #[zod(email())]
    pub email: String,
    #[model(optional)]
    #[zod(.describe("Stage the entry without allowing login yet"))]
    pub staged: Option<bool>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AllowlistInviteRequestDto {
    #[zod(array(email()).nonempty())]
    pub emails: Vec<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AllowlistInviteBatchRequestDto {
    #[zod(int().min(1).max(500))]
    pub count: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AllowlistEntryResponseDto {
    pub entry: AllowlistEntryDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AllowlistEntriesResponseDto {
    pub items: Vec<AllowlistEntryDto>,
}
