use component::{Maybe, Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct User {
    pub id: String,
    pub sub: String,
    pub name: String,
    pub email: String,
    pub disabled: bool,
    pub created_at: JsDate,
    pub deletion_requested_at: Maybe<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
