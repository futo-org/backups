use component::Model;
use http_server::schema::{Schema, Zod, single_line_text};
use js_compat::JsDate;

use crate::enums::ApiTokenScope;

fn name() -> Schema {
    single_line_text().min(1).max(100)
}

fn expiry() -> Schema {
    JsDate::schema().nullable().describe("Null for a token that never expires")
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct ApiTokenDto {
    pub id: String,
    pub name: String,
    #[zod(.describe("The first characters of the token, to tell tokens apart"))]
    pub prefix: String,
    #[zod(.describe("A write scope also grants the matching read scope"))]
    pub scopes: Vec<ApiTokenScope>,
    pub created_at: JsDate,
    #[zod(.describe("Null when the token never expires"))]
    pub expires_at: Option<JsDate>,
    pub last_used_at: Option<JsDate>,
    pub last_used_ip: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct ApiTokenListResponseDto {
    pub tokens: Vec<ApiTokenDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct ApiTokenCreateRequestDto {
    #[zod(name())]
    pub name: String,
    #[zod(.min(1))]
    pub scopes: Vec<ApiTokenScope>,
    #[zod(expiry())]
    pub expires_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct ApiTokenUpdateRequestDto {
    #[zod(name())]
    pub name: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct ApiTokenRotateRequestDto {
    #[zod(expiry())]
    pub expires_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct ApiTokenCreateResponseDto {
    pub token: ApiTokenDto,
    #[zod(.describe("Shown once; send it as \"Authorization: Bearer <secret>\""))]
    pub secret: String,
}
