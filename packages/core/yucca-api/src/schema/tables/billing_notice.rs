use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::BillingNoticeKind;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingNotice {
    pub id: String,
    pub user_id: String,
    pub kind: BillingNoticeKind,
    pub reference: String,
    pub created_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
