use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct ApiToken {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub token_hash: String,
    pub prefix: String,
    pub scopes: Vec<String>,
    pub expires_at: Option<JsDate>,
    pub created_at: JsDate,
    pub last_used_at: Option<JsDate>,
    pub last_used_ip: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}
