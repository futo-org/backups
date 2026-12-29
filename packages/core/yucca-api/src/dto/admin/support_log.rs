use component::Model;
use http_server::schema::Zod;
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SupportLogSessionAdminDto {
    #[zod(.describe("The support code shown to the user; search VictoriaLogs for support_session:<id>"))]
    pub id: String,
    pub user_id: String,
    pub connection_id: Option<String>,
    pub job_id: String,
    pub job_name: String,
    pub includes_paths: bool,
    pub client_version: Option<String>,
    pub line_count: f64,
    pub byte_count: f64,
    pub batch_count: f64,
    pub dropped_line_count: f64,
    pub created_at: JsDate,
    pub last_batch_at: Option<JsDate>,
    pub finished_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SupportLogSessionListResponseDto {
    pub sessions: Vec<SupportLogSessionAdminDto>,
}
