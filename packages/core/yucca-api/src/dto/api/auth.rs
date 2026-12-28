use component::{Model, Rest};
use js_compat::JsObject;

#[derive(Clone, Debug, Model)]
pub struct AuthDto {
    pub id: String,
    pub name: String,
    pub email: String,
    pub session_id: Option<String>,
    pub api_token_id: Option<String>,
    pub scopes: Option<Vec<String>>,
    pub connection_id: Option<String>,
    pub features: JsObject,
    #[model(rest)]
    pub rest: Rest,
}
