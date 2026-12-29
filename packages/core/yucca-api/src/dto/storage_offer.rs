use component::Model;
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq)]
pub struct StorageOfferCreate {
    pub name: String,
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
    pub role_ids: Vec<String>,
    pub discord_user_ids: Vec<String>,
    pub email_template: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct StorageOfferUpdate {
    pub name: String,
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
    pub role_ids: Vec<String>,
    pub discord_user_ids: Vec<String>,
    pub email_template: Option<String>,
    pub expected_revision: f64,
    pub expected_claim_count: f64,
    pub upgrade_count: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct StorageOfferMember {
    pub discord_user_id: String,
    pub role_ids: Vec<String>,
}
