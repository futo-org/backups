use component::{Model, Rest, Row};
use js_compat::JsDate;

pub use crate::dto::email::EmailSuppressionReason;

#[derive(Clone, Debug, Model, Row)]
pub struct EmailSuppression {
    pub id: String,
    pub email: String,
    pub reason: EmailSuppressionReason,
    pub source: String,
    pub detail: Option<String>,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
