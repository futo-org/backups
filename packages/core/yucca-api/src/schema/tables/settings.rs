use component::{Model, Rest, Row};
use js_compat::{JsDate, JsObject};

#[derive(Clone, Debug, Model, Row)]
pub struct Settings {
    pub scope: String,
    pub value: JsObject,
    pub updated_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
