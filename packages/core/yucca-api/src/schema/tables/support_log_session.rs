use component::{Model, Rest, Row};
use js_compat::{JsDate, JsValue};

#[derive(Clone, Debug, Model, Row)]
pub struct SupportLogSession {
    pub id: String,
    pub user_id: String,
    pub connection_id: Option<String>,
    pub job_id: String,
    pub job_name: String,
    pub includes_paths: bool,
    pub client_version: Option<String>,
    pub line_count: JsValue,
    pub byte_count: JsValue,
    pub batch_count: JsValue,
    pub dropped_line_count: JsValue,
    pub created_at: JsDate,
    pub last_batch_at: Option<JsDate>,
    pub finished_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
