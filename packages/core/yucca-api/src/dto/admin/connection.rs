use backups_shared::connections::CONNECTION_TYPES;
use component::Model;
use http_server::schema::Zod;
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct ConnectionAdminDto {
    pub id: String,
    pub user_id: String,
    #[model(rename = "type")]
    #[zod(.describe(&CONNECTION_TYPES.join(" | ")))]
    pub kind: String,
    #[zod(.describe("User-facing label; the user can rename it."))]
    pub name: String,
    #[zod(.describe("Instance identifier the client sent at device login (e.g. a hostname); never changes."))]
    pub client_name: String,
    pub created_at: JsDate,
    pub last_seen_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct ConnectionListResponseDto {
    pub connections: Vec<ConnectionAdminDto>,
}
