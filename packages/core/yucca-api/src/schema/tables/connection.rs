use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct Connection {
    pub id: String,
    pub user_id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub name: String,
    pub created_at: JsDate,
    pub last_seen_at: Option<JsDate>,
    pub client_name: String,
    #[model(rest)]
    pub rest: Rest,
}
