use backups_shared::storage_grant::StorageGrantTemplate;
use component::{Error, FromJs, Maybe, Model, Rest, Result, ToJs};
use http_server::schema::{Schema, Zod, array, boolean, enumeration, int, number, object, string, uuid};
use js_compat::{JsDate, JsValue};

use crate::dto::admin::billing::{free_gigabytes, keeps_valid_minimum};
use crate::repositories::storage_offer::{StorageOfferClaimDetail, StorageOfferWithClaimCount, revision_after};
use crate::schema::tables::storage_offer::StorageOffer;
use crate::utils::js;

const TARGET_MESSAGE: &str = "Choose at least one Discord role or user";
const MINIMUM_MESSAGE: &str = "Keeping the base price requires a subscription";
const REWARD_MESSAGE: &str = "Choose credit terms or a recurring allowance";
const LASTING_MESSAGE: &str = "Credits must last until the offer closes";

fn discord_id() -> Schema {
    string().regex(r"^[1-9]\d{16,19}$", "")
}

fn has_target(offer: &JsValue) -> bool {
    let is_filled = |key| offer.get(key).and_then(JsValue::as_array).is_some_and(|items| !items.is_empty());
    is_filled("roleIds") || is_filled("discordUserIds")
}

fn has_one_reward(offer: &JsValue) -> bool {
    let is_set = |key| js::is_truthy(offer.get(key));
    if is_set("isCredit") {
        !is_set("requiresSubscription") && !is_set("keepMinimum")
    } else {
        !is_set("creditExpiresAt")
    }
}

fn outlasts_offer(offer: &JsValue) -> bool {
    let given = |key| offer.get(key).filter(|value| js::is_truthy(Some(value)));
    match (given("isCredit"), given("endsAt"), given("creditExpiresAt")) {
        (Some(_), Some(ends_at), Some(expires_at)) => js::is_at_most(ends_at, expires_at),
        _ => true,
    }
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict,
    .refine(has_target).error(TARGET_MESSAGE)
    .refine(keeps_valid_minimum).error(MINIMUM_MESSAGE)
    .refine(has_one_reward).error(REWARD_MESSAGE)
    .refine(outlasts_offer).error(LASTING_MESSAGE)
)]
pub struct StorageOfferCreateDto {
    #[zod(boolean().optional())]
    pub is_credit: Maybe<bool>,
    pub credit_expires_at: Maybe<JsDate>,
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
#[zod(strict,
    .refine(has_target).error(TARGET_MESSAGE)
    .refine(keeps_valid_minimum).error(MINIMUM_MESSAGE)
    .refine(has_one_reward).error(REWARD_MESSAGE)
    .refine(outlasts_offer).error(LASTING_MESSAGE)
)]
pub struct StorageOfferUpdateDto {
    #[zod(boolean().optional())]
    pub is_credit: Maybe<bool>,
    pub credit_expires_at: Maybe<JsDate>,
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

fn offer_schema() -> Schema {
    object([
        ("isCredit", boolean().optional()),
        ("creditExpiresAt", JsDate::schema().nullable().optional()),
        ("name", string().trim().min(1).max(100)),
        ("freeGigabytes", free_gigabytes()),
        ("requiresSubscription", boolean()),
        ("keepMinimum", boolean()),
        ("endsAt", JsDate::schema().nullable()),
        ("roleIds", array(discord_id()).max(250)),
        ("discordUserIds", array(discord_id()).max(1000)),
        ("emailTemplate", enumeration(StorageGrantTemplate::ALL).nullable()),
        ("id", uuid()),
        ("createdAt", JsDate::schema()),
        ("createdBy", string()),
        ("closedAt", JsDate::schema().nullable()),
        ("closedBy", string().nullable()),
        ("revision", int().positive()),
        ("claimCount", number()),
    ])
}

/// The response has its fields in this order, which is the one of the table; the documentation has them in the order
/// of the schema.
#[derive(Clone, Debug, Model, Zod)]
#[zod(schema = offer_schema())]
pub struct StorageOfferDto {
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
    pub is_credit: Maybe<bool>,
    pub credit_expires_at: Maybe<JsDate>,
    #[model(rest)]
    pub rest: Rest,
    pub claim_count: f64,
    pub revision: f64,
}

macro_rules! from_offer {
    ($row:ident, |$offer:ident| $claim_count:expr) => {
        impl TryFrom<$row> for StorageOfferDto {
            type Error = Error;

            fn try_from($offer: $row) -> Result<Self> {
                Ok(Self {
                    claim_count: $claim_count,
                    revision: revision_after($offer.edit_history.as_ref())?,
                    id: $offer.id,
                    name: $offer.name,
                    role_ids: $offer.role_ids,
                    discord_user_ids: $offer.discord_user_ids,
                    free_gigabytes: $offer.free_gigabytes,
                    requires_subscription: $offer.requires_subscription,
                    keep_minimum: $offer.keep_minimum,
                    ends_at: $offer.ends_at,
                    email_template: $offer.email_template,
                    created_by: $offer.created_by,
                    created_at: $offer.created_at,
                    closed_at: $offer.closed_at,
                    closed_by: $offer.closed_by,
                    is_credit: Maybe::Value($offer.is_credit),
                    credit_expires_at: Maybe::or_null($offer.credit_expires_at),
                    rest: $offer.rest.without(&["editHistory", "claimCount"]),
                })
            }
        }
    };
}

from_offer!(StorageOffer, |offer| 0.0);
from_offer!(StorageOfferWithClaimCount, |offer| match &offer.claim_count {
    count if count.is_nullish() => 0.0,
    count => js::to_number(count),
});

#[derive(Clone, Debug, Model, Zod)]
pub struct StorageOfferListDto {
    pub offers: Vec<StorageOfferDto>,
}

fn change_schema() -> Schema {
    object([
        ("isCredit", boolean().optional()),
        ("creditExpiresAt", string().nullable().optional()),
        ("changedBy", string()),
        ("changedAt", string()),
        ("upgraded", number()),
        ("changedFields", array(string())),
        ("name", string()),
        ("freeGigabytes", free_gigabytes()),
        ("requiresSubscription", boolean()),
        ("keepMinimum", boolean()),
        ("endsAt", string().nullable()),
    ])
}

fn claimed_schema() -> Schema {
    object([
        ("creditId", uuid().nullable()),
        ("entitlementId", uuid().nullable()),
        ("userId", uuid().nullable()),
        ("email", string().nullable()),
        ("discordUserId", discord_id()),
        ("claimedAt", JsDate::schema()),
        ("freeGigabytes", free_gigabytes().nullable()),
        ("requiresSubscription", boolean().nullable()),
        ("keepMinimum", boolean().nullable()),
        ("endsAt", JsDate::schema().nullable()),
        ("revokedAt", JsDate::schema().nullable()),
        ("storedBytes", number().nullable()),
    ])
}

/// The response has its fields in this order, which is the one of the query.
#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed, schema = claimed_schema())]
pub struct StorageOfferClaimed {
    pub entitlement_id: Option<String>,
    pub credit_id: Option<String>,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub discord_user_id: String,
    pub claimed_at: JsDate,
    pub revoked_at: Option<JsDate>,
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: Option<bool>,
    pub keep_minimum: Option<bool>,
    pub ends_at: Option<JsDate>,
    pub stored_bytes: Option<f64>,
}

impl From<StorageOfferClaimDetail> for StorageOfferClaimed {
    fn from(claim: StorageOfferClaimDetail) -> Self {
        Self {
            entitlement_id: claim.entitlement_id,
            credit_id: claim.credit_id,
            user_id: claim.user_id,
            email: claim.email,
            discord_user_id: claim.discord_user_id,
            claimed_at: claim.claimed_at,
            revoked_at: claim.revoked_at,
            free_gigabytes: claim.free_gigabytes,
            requires_subscription: claim.requires_subscription,
            keep_minimum: claim.keep_minimum,
            ends_at: claim.ends_at,
            stored_bytes: None,
        }
    }
}

#[derive(Clone, Debug, Model, Zod)]
pub struct StorageOfferClaimsDto {
    #[zod(array(change_schema()))]
    pub history: Vec<JsValue>,
    pub claims: Vec<StorageOfferClaimed>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict, unnamed)]
pub struct StorageOfferMemberDto {
    #[zod(discord_id())]
    pub discord_user_id: String,
    #[zod(array(discord_id()).max(250))]
    pub role_ids: Vec<String>,
    #[model(rest)]
    pub rest: Rest,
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
    #[zod(int().positive().optional())]
    pub expected_revision: Maybe<f64>,
}

impl StorageOfferClaimDto {
    pub fn member(&self) -> Result<StorageOfferMemberDto> {
        StorageOfferMemberDto::from_js(self.to_js())
    }
}
