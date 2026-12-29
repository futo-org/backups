use component::{Model, Rest, Row};
use js_compat::{JsDate, JsValue};

#[derive(Clone, Debug, Model, Row)]
pub struct ConnectionMetrics {
    pub connection_id: String,
    pub size_bytes: JsValue,
    pub object_count: JsValue,
    pub billable_bytes: JsValue,
    pub repository_count: f64,
    pub updated_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
