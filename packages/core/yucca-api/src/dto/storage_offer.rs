use backups_shared::storage_grant::StorageGrantTemplate;
use component::Model;
use http_server::schema::{Schema, Zod, array, enumeration, int, string, uuid};
use js_compat::{JsDate, JsValue};

use crate::dto::admin::billing::{free_gigabytes, keeps_valid_minimum};

const TARGET_MESSAGE: &str = "Choose at least one Discord role or user";
const MINIMUM_MESSAGE: &str = "Keeping the base price requires a subscription";

fn discord_id() -> Schema {
    string().regex(r"^[1-9]\d{16,19}$", "")
}

fn has_target(offer: &JsValue) -> bool {
    let is_filled = |key| offer.get(key).and_then(JsValue::as_array).is_some_and(|items| !items.is_empty());
    is_filled("roleIds") || is_filled("discordUserIds")
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict, .refine(has_target).error(TARGET_MESSAGE).refine(keeps_valid_minimum).error(MINIMUM_MESSAGE))]
pub struct StorageOfferCreateDto {
    #[zod(.trim().min(1).max(100))]
    pub name: String,
    #[zod(free_gigabytes())]
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
    #[zod(array(discord_id()).max(250))]
    pub role_ids: Vec<String>,
    #[zod(array(discord_id()).max(1000))]
    pub discord_user_ids: Vec<String>,
    #[zod(enumeration(StorageGrantTemplate::ALL).nullable())]
    pub email_template: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict, .refine(has_target).error(TARGET_MESSAGE).refine(keeps_valid_minimum).error(MINIMUM_MESSAGE))]
pub struct StorageOfferUpdateDto {
    #[zod(.trim().min(1).max(100))]
    pub name: String,
    #[zod(free_gigabytes())]
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
    #[zod(array(discord_id()).max(250))]
    pub role_ids: Vec<String>,
    #[zod(array(discord_id()).max(1000))]
    pub discord_user_ids: Vec<String>,
    #[zod(enumeration(StorageGrantTemplate::ALL).nullable())]
    pub email_template: Option<String>,
    #[zod(int().positive())]
    pub expected_revision: f64,
    #[zod(int().nonnegative())]
    pub expected_claim_count: f64,
    #[zod(int().nonnegative())]
    pub upgrade_count: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct StorageOfferDto {
    #[zod(.trim().min(1).max(100))]
    pub name: String,
    #[zod(free_gigabytes())]
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
    #[zod(array(discord_id()).max(250))]
    pub role_ids: Vec<String>,
    #[zod(array(discord_id()).max(1000))]
    pub discord_user_ids: Vec<String>,
    #[zod(enumeration(StorageGrantTemplate::ALL).nullable())]
    pub email_template: Option<String>,
    #[zod(uuid())]
    pub id: String,
    pub created_at: JsDate,
    pub created_by: String,
    pub closed_at: Option<JsDate>,
    pub closed_by: Option<String>,
    #[zod(int().positive())]
    pub revision: f64,
    pub claim_count: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct StorageOfferListDto {
    pub offers: Vec<StorageOfferDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct StorageOfferChange {
    pub changed_by: String,
    pub changed_at: String,
    pub upgraded: f64,
    pub changed_fields: Vec<String>,
    pub name: String,
    #[zod(free_gigabytes())]
    pub free_gigabytes: f64,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct StorageOfferClaimed {
    #[zod(uuid().nullable())]
    pub entitlement_id: Option<String>,
    #[zod(uuid().nullable())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    #[zod(discord_id())]
    pub discord_user_id: String,
    pub claimed_at: JsDate,
    #[zod(free_gigabytes().nullable())]
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: Option<bool>,
    pub keep_minimum: Option<bool>,
    pub ends_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub stored_bytes: Option<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct StorageOfferClaimsDto {
    pub history: Vec<StorageOfferChange>,
    pub claims: Vec<StorageOfferClaimed>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict, unnamed)]
pub struct StorageOfferMemberDto {
    #[zod(discord_id())]
    pub discord_user_id: String,
    #[zod(array(discord_id()).max(250))]
    pub role_ids: Vec<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict, unnamed)]
pub struct StorageOfferClaimDto {
    #[zod(discord_id())]
    pub discord_user_id: String,
    #[zod(array(discord_id()).max(250))]
    pub role_ids: Vec<String>,
    #[zod(uuid())]
    pub expected_user_id: String,
    #[model(optional)]
    #[zod(int().positive().optional())]
    pub expected_revision: Option<f64>,
}
