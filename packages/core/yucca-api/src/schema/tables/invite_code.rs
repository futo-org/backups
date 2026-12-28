use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, Row)]
pub struct InviteCode {
    pub id: String,
    pub code: String,
    pub name: String,
    pub max_uses: Option<f64>,
    pub expires_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
