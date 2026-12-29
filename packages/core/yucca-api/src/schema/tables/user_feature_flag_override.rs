use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct UserFeatureFlagOverride {
    pub id: String,
    pub user_id: String,
    pub flag: String,
    pub value: bool,
    pub set_by: String,
    pub reason: Option<String>,
    pub created_at: JsDate,
    pub updated_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
