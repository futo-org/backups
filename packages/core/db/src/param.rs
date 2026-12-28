use js_compat::JsDate;

#[derive(Clone, Debug, PartialEq)]
pub enum SqlParam {
    Null,
    Text(String),
    Bool(bool),
    Timestamp(JsDate),
}
