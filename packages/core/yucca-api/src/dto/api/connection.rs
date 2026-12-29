use backups_shared::connections::CONNECTION_TYPES;
use component::{Maybe, Model, Rest};
use http_server::schema::{Schema, Zod, array, enumeration, single_line_text, stringbool, uuid};
use js_compat::{JsDate, JsObject};

fn name() -> Schema {
    single_line_text().min(1).max(120)
}

#[derive(Clone, Debug, Model, Zod)]
pub struct ConnectionDto {
    pub id: String,
    #[model(optional)]
    #[zod(skip)]
    pub user_id: Option<String>,
    #[model(rename = "type")]
    #[zod(.meta(JsObject::new().with("enum", CONNECTION_TYPES.to_vec())))]
    pub kind: String,
    pub name: String,
    pub created_at: JsDate,
    pub last_seen_at: Option<JsDate>,
    #[model(optional)]
    #[zod(skip)]
    pub client_name: Option<String>,
    pub repository_count: f64,
    #[zod(.describe(
        "Devices signed in to this connection; deleting it while any are requires `force`, which signs them out."
    ))]
    pub session_count: f64,
    #[zod(.describe("Rolled-up storage across this connection’s repositories (RGW size)."))]
    pub size_bytes: f64,
    #[zod(.describe("Rolled-up object count across this connection’s repositories."))]
    pub object_count: f64,
    #[zod(.describe("Billed bytes: per-object min-size floor applied (immich exempt)."))]
    pub billable_bytes: f64,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Zod)]
#[zod(codec)]
pub struct ConnectionListResponseDto {
    pub connections: Vec<ConnectionDto>,
}

#[derive(Clone, Debug, Model, Zod)]
pub struct ConnectionResponseDto {
    pub connection: ConnectionDto,
}

#[derive(Clone, Debug, Model, Zod)]
pub struct ConnectionCreateRequestDto {
    #[model(rename = "type")]
    #[zod(enumeration(CONNECTION_TYPES))]
    pub kind: String,
    #[zod(name())]
    pub name: String,
}

#[derive(Clone, Debug, Model, Zod)]
pub struct ConnectionUpdateRequestDto {
    #[zod(name())]
    pub name: Maybe<String>,
}

#[derive(Clone, Debug, Model, Zod)]
pub struct ConnectionAdoptRequestDto {
    #[zod(array(uuid()).nonempty().describe(
        "Repositories to move to this one, from the default connection or a connection of the same type"
    ))]
    pub repository_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct ConnectionDeleteQueryDto {
    #[model(optional)]
    #[zod(stringbool()
        .optional()
        .meta(JsObject::new().with("type", "boolean"))
        .describe("Sign out every device bound to this connection instead of refusing with 409"))]
    pub force: Option<bool>,
}
