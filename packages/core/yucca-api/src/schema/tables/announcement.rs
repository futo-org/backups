use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct Announcement {
    pub id: String,
    pub title: String,
    pub body: String,
    pub severity: String,
    pub dismissable: bool,
    pub show_signed_out: bool,
    pub link_label: Option<String>,
    pub link_url: Option<String>,
    pub expires_at: JsDate,
    pub apps: Vec<String>,
    pub connection_types: Vec<String>,
    pub feature_flags: Vec<String>,
    pub testing_group_ids: Vec<String>,
    pub created_by: String,
    pub created_at: JsDate,
    pub updated_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
