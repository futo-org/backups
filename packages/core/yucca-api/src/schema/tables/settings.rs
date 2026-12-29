use component::{Model, Rest, Row};
use js_compat::{JsDate, JsValue};

#[derive(Clone, Debug, Model, Row)]
pub struct Settings {
    pub scope: String,
    pub value: JsValue,
    pub updated_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
