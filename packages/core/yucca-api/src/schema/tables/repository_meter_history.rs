use component::{Model, Rest, Row};
use js_compat::{JsDate, JsValue};

#[derive(Clone, Debug, Model, Row)]
pub struct RepositoryMeterHistory {
    pub id: String,
    pub repository_id: String,
    pub size_bytes: JsValue,
    pub object_count: JsValue,
    pub timestamp: JsDate,
    pub storage_cluster_code: String,
    pub user_id: String,
    pub connection_id: String,
    pub connection_type: String,
    #[model(rest)]
    pub rest: Rest,
}
