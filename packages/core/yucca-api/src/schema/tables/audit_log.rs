use component::{Model, Rest, Row};
use js_compat::{JsDate, JsObject};

use crate::schema::enums::AuditAction;

#[derive(Clone, Debug, Model, Row)]
pub struct AuditLog {
    pub id: String,
    pub action: AuditAction,
    pub user_id: Option<String>,
    pub detail: JsObject,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
