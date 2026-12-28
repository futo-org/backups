use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct TestingGroup {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub stage: Option<String>,
    pub flags: Vec<String>,
    pub created_at: JsDate,
    pub updated_at: JsDate,
    pub discord_tester_role: bool,
    #[model(rest)]
    pub rest: Rest,
}
