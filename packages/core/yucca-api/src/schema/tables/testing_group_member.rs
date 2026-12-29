use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct TestingGroupMember {
    pub id: String,
    pub testing_group_id: String,
    pub user_id: String,
    pub invite_link_id: Option<String>,
    pub added_by: String,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
