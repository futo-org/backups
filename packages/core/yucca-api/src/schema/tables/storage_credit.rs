use component::{Model, Rest, Row};
use http_server::schema::Zod;
use js_compat::{JsDate, JsValue};

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
pub enum StorageCreditSource {
    Staff,
    Offer,
    Purchase,
}

#[derive(Clone, Debug, Model, Row)]
pub struct StorageCredit {
    pub id: String,
    pub user_id: String,
    pub source: StorageCreditSource,
    pub reference: String,
    pub megabyte_months: JsValue,
    pub reason: String,
    pub created_by: String,
    pub created_at: JsDate,
    pub ends_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub revoked_by: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct StorageCreditDay {
    pub id: String,
    pub user_id: String,
    pub usage_record_id: Option<String>,
    pub day: JsDate,
    pub user_ids: Vec<String>,
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub anchor_day: f64,
    pub byte_days: String,
    pub required: JsValue,
    pub funded: JsValue,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct StorageCreditDebit {
    pub id: String,
    pub credit_id: String,
    pub day_id: String,
    pub megabyte_months: JsValue,
    #[model(rest)]
    pub rest: Rest,
}
