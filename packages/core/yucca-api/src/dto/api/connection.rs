use component::{Maybe, Model, Rest};
use js_compat::JsDate;

#[derive(Clone, Debug, Model)]
pub struct ConnectionDto {
    pub id: String,
    #[model(optional)]
    pub user_id: Option<String>,
    #[model(rename = "type")]
    pub kind: String,
    pub name: String,
    pub created_at: JsDate,
    pub last_seen_at: Option<JsDate>,
    #[model(optional)]
    pub client_name: Option<String>,
    pub repository_count: f64,
    pub session_count: f64,
    pub size_bytes: f64,
    pub object_count: f64,
    pub billable_bytes: f64,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionListResponse {
    pub connections: Vec<ConnectionDto>,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionResponse {
    pub connection: ConnectionDto,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionCreateRequest {
    #[model(rename = "type")]
    pub kind: String,
    pub name: String,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionUpdateRequest {
    pub name: Maybe<String>,
}

#[derive(Clone, Debug, Model)]
pub struct ConnectionAdoptRequest {
    pub repository_ids: Vec<String>,
}
