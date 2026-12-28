use component::{Model, Rest, Row};
use js_compat::{JsDate, JsValue};

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryMeter {
    pub repository_id: String,
    pub size_bytes: JsValue,
    pub object_count: JsValue,
    pub timestamp: JsDate,
    pub storage_cluster_code: String,
    #[model(rest)]
    pub rest: Rest,
}
