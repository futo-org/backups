use component::{Model, Rest, Row};
use js_compat::{JsDate, JsObject};

#[derive(Clone, Debug, Model, PartialEq)]
pub struct StorageOfferEdit {
    pub changed_by: String,
    pub changed_at: String,
    pub upgraded: f64,
    pub changed_fields: Vec<String>,
    pub name: String,
    pub is_credit: bool,
    pub credit_expires_at: Option<String>,
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<String>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct StorageOffer {
    pub id: String,
    pub name: String,
    pub role_ids: Vec<String>,
    pub discord_user_ids: Vec<String>,
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
    pub email_template: Option<String>,
    pub created_by: String,
    pub created_at: JsDate,
    pub closed_at: Option<JsDate>,
    pub closed_by: Option<String>,
    pub edit_history: Option<JsObject>,
    pub is_credit: bool,
    pub credit_expires_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
