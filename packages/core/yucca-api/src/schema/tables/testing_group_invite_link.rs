use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct TestingGroupInviteLink {
    pub id: String,
    pub testing_group_id: String,
    pub label: Option<String>,
    pub token: String,
    pub max_uses: Option<f64>,
    pub uses: f64,
    pub expires_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub created_by: String,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
