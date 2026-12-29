use backups_shared::connections::CONNECTION_TYPES;
use component::{Model, Rest};
use http_server::schema::{Schema, Zod, boolean, object, string};
use js_compat::{JsDate, JsObject};

#[derive(Clone, Copy, Debug, Model, PartialEq, Zod)]
#[zod(id = "SessionKind")]
pub enum SessionKind {
    Web,
    Device,
}

#[derive(Clone, Debug, Model, Zod)]
#[zod(unnamed)]
pub struct UserSessionConnection {
    pub id: String,
    pub name: String,
    #[model(rename = "type")]
    #[zod(.meta(JsObject::new().with("enum", CONNECTION_TYPES.to_vec())))]
    pub kind: String,
}

fn session_schema() -> Schema {
    object([
        ("id", string()),
        ("kind", SessionKind::schema().nullable().describe("Null for sessions created before kinds were recorded")),
        ("current", boolean().describe("Whether this is the session making the request")),
        ("createdAt", JsDate::schema().nullable().describe("Null for sessions created before this was recorded")),
        ("lastSeenAt", JsDate::schema().nullable()),
        ("lastSeenIp", string().nullable()),
        ("userAgent", string().nullable()),
        (
            "connection",
            UserSessionConnection::schema().nullable().describe("The connection a device session is bound to"),
        ),
    ])
}

/// The service builds its fields in this order; the response has them in the order of the schema.
#[derive(Clone, Debug, Model, Zod)]
#[zod(codec, schema = session_schema())]
pub struct UserSessionDto {
    pub id: String,
    pub created_at: Option<JsDate>,
    pub last_seen_at: Option<JsDate>,
    pub last_seen_ip: Option<String>,
    pub user_agent: Option<String>,
    pub kind: Option<SessionKind>,
    pub current: bool,
    pub connection: Option<UserSessionConnection>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Zod)]
#[zod(codec)]
pub struct UserSessionListResponseDto {
    pub sessions: Vec<UserSessionDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserSessionRevokeOthersResponseDto {
    #[zod(.describe("Number of web sessions signed out"))]
    pub revoked: f64,
}
