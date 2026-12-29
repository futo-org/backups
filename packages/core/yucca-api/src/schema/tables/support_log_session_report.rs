use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct SupportLogSessionReport {
    pub id: String,
    pub session_id: String,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
