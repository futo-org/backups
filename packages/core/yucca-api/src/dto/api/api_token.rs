use component::{Model, Rest};
use http_server::schema::{Schema, Zod, array, object, single_line_text, string};
use js_compat::JsDate;

use crate::enums::ApiTokenScope;

fn name() -> Schema {
    single_line_text().min(1).max(100)
}

fn expiry() -> Schema {
    JsDate::schema().nullable().describe("Null for a token that never expires")
}

fn token_schema() -> Schema {
    object([
        ("id", string()),
        ("name", string()),
        ("prefix", string().describe("The first characters of the token, to tell tokens apart")),
        ("scopes", array(ApiTokenScope::schema()).describe("A write scope also grants the matching read scope")),
        ("createdAt", JsDate::schema()),
        ("expiresAt", JsDate::schema().nullable().describe("Null when the token never expires")),
        ("lastUsedAt", JsDate::schema().nullable()),
        ("lastUsedIp", string().nullable()),
    ])
}

/// The service builds its fields in this order; the response has them in the order of the schema.
#[derive(Clone, Debug, Model, Zod)]
#[zod(codec, schema = token_schema())]
pub struct ApiTokenDto {
    pub id: String,
    pub name: String,
    pub prefix: String,
    pub expires_at: Option<JsDate>,
    pub created_at: JsDate,
    pub last_used_at: Option<JsDate>,
    pub last_used_ip: Option<String>,
    pub scopes: Vec<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Zod)]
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

#[derive(Clone, Debug, Model, Zod)]
#[zod(codec)]
pub struct ApiTokenCreateResponseDto {
    pub token: ApiTokenDto,
    #[zod(.describe("Shown once; send it as \"Authorization: Bearer <secret>\""))]
    pub secret: String,
}
