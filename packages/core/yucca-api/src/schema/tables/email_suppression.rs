use component::{Model, Rest, Row};
use js_compat::JsDate;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum EmailSuppressionReason {
    Unsubscribed,
    Complained,
    Bounced,
}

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
