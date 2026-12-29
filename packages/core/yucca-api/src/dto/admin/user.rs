use component::Model;
use http_server::schema::{Zod, enumeration, single_line_text};
use js_compat::{JsDate, JsObject};

use crate::dto::admin::billing::staff_reason;
use crate::dto::pagination::{SortOrder, cursor_schema, limit_schema};

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserDto {
    pub id: String,
    pub sub: String,
    pub name: String,
    pub email: String,
    pub disabled: bool,
    pub created_at: JsDate,
    #[zod(.describe("Set once staff asked to delete the account and its data"))]
    pub deletion_requested_at: Option<JsDate>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct UserListQueryDto {
    #[model(optional)]
    #[zod(cursor_schema())]
    pub cursor: Option<String>,
    #[model(optional)]
    #[zod(limit_schema())]
    pub limit: Option<String>,
    #[model(optional)]
    #[zod(single_line_text()
        .max(200)
        .optional()
        .describe("Matches email or name (substring) or sub (exact)"))]
    pub q: Option<String>,
    #[model(optional)]
    #[zod(enumeration(["createdAt", "email"])
        .optional()
        .meta(JsObject::new().with("id", "UserSortField").with("default", "createdAt")))]
    pub sort: Option<String>,
    #[model(optional)]
    #[zod(.meta(JsObject::new().with("default", "desc")))]
    pub order: Option<SortOrder>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserListResponseDto {
    pub items: Vec<UserDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserDiscordLinkDto {
    pub discord_user_id: String,
    pub discord_username: String,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserGetResponseDto {
    pub user: UserDto,
    pub discord_link: Option<UserDiscordLinkDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserDiscordLinkRequestDto {
    #[zod(.max(64))]
    pub discord_user_id: String,
    #[model(optional)]
    #[zod(single_line_text().max(120).optional())]
    pub discord_username: Option<String>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct UserUpdateRequestDto {
    #[model(optional)]
    pub disabled: Option<bool>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserAccountDeletionRequestDto {
    #[zod(staff_reason())]
    pub reason: String,
    #[zod(.describe("Also delete the account at the identity provider (Clerk)"))]
    pub delete_from_auth_provider: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserUpdateResponseDto {
    pub user: UserDto,
}
