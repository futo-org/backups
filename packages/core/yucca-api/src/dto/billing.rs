use component::Model;
use http_server::schema::{Schema, Zod, int, iso_date, string, url, uuid};
use js_compat::{JsDate, JsValue};

use crate::schema::enums::{BillingInactiveReason, BillingRoute, BillingStatus};
use crate::schema::tables::storage_credit::StorageCreditSource;
use crate::utils::country::{current_region_code, is_checkout_country};
use crate::utils::entitlement::CurrentEntitlement;

fn text(value: &JsValue) -> &str {
    value.as_str().unwrap_or_default()
}

fn country() -> Schema {
    string()
        .regex("^[A-Za-z]{2}$", "")
        .error("Enter a two-letter country code")
        .transform(|code| current_region_code(text(&code)).map_or(code, JsValue::from))
        .refine(|code| is_checkout_country(text(code)).unwrap_or(false))
        .error("Select the country of your billing address")
}

fn nullable_int() -> Schema {
    int().nullable()
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingCheckoutRequestDto {
    #[zod(country())]
    pub country: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingRedirectDto {
    #[zod(url().describe("Where to send the browser next"))]
    pub url: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingPaymentForm {
    pub publishable_key: String,
    pub customer_session_client_secret: String,
    #[zod(url().nullable().describe("POST this URL from client to confirm the client's IP for billing purposes"))]
    pub ip_confirmation_url: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingCheckoutDto {
    #[zod(url().nullable().describe("Where to send the browser to pay on Stripe's page"))]
    pub url: Option<String>,
    #[zod(.describe("What the card form on the billing page needs, for countries paid there"))]
    pub payment: Option<BillingPaymentForm>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingPaymentMethodForm {
    pub publishable_key: String,
    pub customer_session_client_secret: String,
    #[zod(url().nullable().describe("POST this URL from client to confirm the client's IP for billing purposes"))]
    pub ip_confirmation_url: Option<String>,
    pub country: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingPaymentMethodDto {
    #[zod(url().nullable().describe("Where to send the browser to change the card on Stripe's page"))]
    pub url: Option<String>,
    #[zod(.describe("What the card form on the billing page needs, for subscriptions paid there"))]
    pub form: Option<BillingPaymentMethodForm>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingIpConfirmationQueryDto {
    #[zod(.min(1))]
    pub token: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingPaymentMethodReplaceRequestDto {
    #[zod(.min(1).describe("The ConfirmationToken the card form made"))]
    pub confirmation_token: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingPaymentMethodFinishRequestDto {
    #[zod(.min(1).describe("The card setup whose bank check just finished"))]
    pub setup_intent: String,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
#[model(rename_all = "snake_case")]
pub enum BillingPaymentMethodStatus {
    Replaced,
    RequiresAction,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingPaymentMethodResultDto {
    pub status: BillingPaymentMethodStatus,
    pub setup_intent: String,
    #[zod(.describe("For the bank check the browser must show, when one is needed"))]
    pub client_secret: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingPaymentRequestDto {
    #[zod(country())]
    pub country: String,
    #[zod(.min(1).describe("The ConfirmationToken the card form made"))]
    pub confirmation_token: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingPaymentFinishRequestDto {
    #[zod(.min(1).describe("The subscription whose bank check just finished"))]
    pub subscription: String,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
#[model(rename_all = "snake_case")]
pub enum BillingPaymentStatus {
    Active,
    RequiresAction,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingPaymentDto {
    pub status: BillingPaymentStatus,
    pub subscription: String,
    #[zod(.describe("For the bank check the browser must show, when one is needed"))]
    pub client_secret: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingCountry {
    #[zod(.describe("ISO 3166-1 alpha-2 code checkout accepts"))]
    pub code: String,
    #[zod(.describe("Whether FUTO Backups can take payments from this country"))]
    pub supported: bool,
    #[zod(.describe("Where this country pays, when it can"))]
    pub route: Option<BillingRoute>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingCountriesDto {
    pub countries: Vec<BillingCountry>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingUsageDay {
    #[zod(iso_date())]
    pub day: String,
    #[zod(int())]
    pub megabyte_months: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingStatement {
    #[zod(uuid())]
    pub id: String,
    pub status: String,
    pub period_start: JsDate,
    pub period_end: JsDate,
    #[zod(int().describe("Usage in this period"))]
    pub megabyte_months: f64,
    #[zod(int().describe("Usage from earlier periods charged in this statement"))]
    pub carried_over_megabyte_months: f64,
    #[zod(.describe("Whether this period was not charged and its usage carried to a later period"))]
    pub carried_forward: bool,
    #[zod(int())]
    pub subtotal: f64,
    #[zod(int())]
    pub tax: f64,
    #[zod(int())]
    pub total: f64,
    pub currency: String,
    #[zod(url().nullable())]
    pub document_url: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct BillingPricingDto {
    #[zod(.describe(
        "Price per terabyte-month for new subscriptions, in cents/minor unit. Null when it cannot be read."
    ))]
    pub price_per_terabyte_month: Option<String>,
    #[zod(.describe("Currency of the price"))]
    pub currency: Option<String>,
    #[zod(int().describe("The least usage a period with any usage is charged for"))]
    pub minimum_megabyte_months: f64,
    #[zod(nullable_int().describe(
        "What the least usage costs, in cents/minor unit. Null charges it at the price."
    ))]
    pub minimum_megabyte_months_charge: Option<f64>,
    #[zod(.describe("When usage starts being charged, in UTC"))]
    pub starts_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct StorageAllowance {
    #[model(optional)]
    #[zod(int()
        .positive()
        .optional()
        .describe("Free decimal GB shared by the family. Omitted for unlimited storage."))]
    pub free_gigabytes: Option<f64>,
    #[model(optional)]
    #[zod(.describe("Whether current billable storage exceeds the allowance."))]
    pub over_quota: Option<bool>,
    #[zod(.describe("When storage stops being free. Null when it never does."))]
    pub ends_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct SubscriptionStorageAllowance {
    #[model(optional)]
    #[zod(int()
        .positive()
        .optional()
        .describe("Free decimal GB shared by the family. Omitted for unlimited storage."))]
    pub free_gigabytes: Option<f64>,
    #[model(optional)]
    #[zod(.describe("Whether current billable storage exceeds the allowance."))]
    pub over_quota: Option<bool>,
    #[zod(.describe("When storage stops being free. Null when it never does."))]
    pub ends_at: Option<JsDate>,
    #[zod(.describe("Whether the payer has an active subscription."))]
    pub active: bool,
    #[model(optional)]
    #[zod(.describe("This allowance is additional to the base plan, whose minimum still applies."))]
    pub keep_minimum: Option<bool>,
    #[model(optional)]
    #[zod(int()
        .positive()
        .optional()
        .describe("Storage covered by a separate grant that also waives the minimum."))]
    pub minimum_waived_gigabytes: Option<f64>,
    #[model(optional)]
    #[zod(.describe("When the separate base price waiver ends."))]
    pub minimum_waived_until: Option<JsDate>,
}

impl SubscriptionStorageAllowance {
    pub fn new(entitlement: CurrentEntitlement, active: bool) -> Self {
        Self {
            free_gigabytes: entitlement.free_gigabytes,
            over_quota: entitlement.over_quota,
            ends_at: entitlement.ends_at,
            active,
            keep_minimum: entitlement.keep_minimum,
            minimum_waived_gigabytes: entitlement.minimum_waived_gigabytes,
            minimum_waived_until: entitlement.minimum_waived_until,
        }
    }
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct StorageBalance {
    #[zod(int())]
    pub available: f64,
    #[zod(int())]
    pub covered: f64,
    pub period_end: Option<JsDate>,
    #[zod(int())]
    pub minimum: f64,
    pub access: bool,
    pub history: Vec<StorageBalanceLot>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct StorageBalanceLot {
    #[zod(uuid())]
    pub id: String,
    pub source: StorageCreditSource,
    pub created_at: JsDate,
    pub ends_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    #[zod(int())]
    pub amount: f64,
    #[zod(int())]
    pub spent: f64,
    #[zod(int())]
    pub available: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingEstimate {
    #[zod(int())]
    pub megabyte_months: f64,
    #[zod(int().describe("Usage from earlier periods not charged yet"))]
    pub carried_over_megabyte_months: f64,
    #[zod(int().describe("In the minor unit of the currency, including carried-over usage"))]
    pub amount: f64,
    pub currency: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingPayer {
    pub name: String,
    pub backups_allowed: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct BillingDto {
    #[zod(.describe("Whether this deployment takes payments"))]
    pub enabled: bool,
    #[zod(.describe("Whether new backups need an active subscription"))]
    pub required: bool,
    #[zod(.describe("When usage starts being charged, in UTC"))]
    pub starts_at: Option<JsDate>,
    #[zod(.describe("Whether usage is being charged"))]
    pub started: bool,
    #[zod(.describe(
        "Price per terabyte-month this account pays, in cents/minor unit. Read from the provider on every request."
    ))]
    pub price_per_terabyte_month: Option<String>,
    #[zod(.describe("Currency of the price and the minimum charge"))]
    pub currency: Option<String>,
    #[zod(nullable_int().describe("Minimum required charge, in cents/minor unit."))]
    pub minimum_charge: Option<f64>,
    #[zod(int().describe("The least usage a period with any usage is charged for"))]
    pub minimum_megabyte_months: f64,
    #[zod(nullable_int().describe(
        "What the least usage costs, in cents/minor unit. Null charges it at the price."
    ))]
    pub minimum_megabyte_months_charge: Option<f64>,
    #[zod(int().describe("How long backups continue after a failed payment"))]
    pub grace_period_days: f64,
    #[zod(int().describe("How long data is kept after a subscription ends"))]
    pub retention_days: f64,
    #[zod(int().describe("How long a user who leaves or is removed from a family waits before joining another"))]
    pub rejoin_wait_days: f64,
    #[zod(BillingStatus::schema().id("BillingStatus").nullable())]
    pub status: Option<BillingStatus>,
    #[zod(BillingRoute::schema().id("BillingRoute").nullable())]
    pub route: Option<BillingRoute>,
    pub current_period_start: Option<JsDate>,
    pub current_period_end: Option<JsDate>,
    pub cancel_at: Option<JsDate>,
    #[zod(BillingInactiveReason::schema()
        .id("BillingInactiveReason")
        .nullable()
        .describe("Why the subscription is inactive, when it is"))]
    pub inactive_reason: Option<BillingInactiveReason>,
    #[zod(.describe("When the current payment failure started"))]
    pub payment_failed_at: Option<JsDate>,
    pub estimate: Option<BillingEstimate>,
    pub statements: Vec<BillingStatement>,
    #[zod(int().describe(
        "Backups this user pays for, or must pay for to keep, including their family members'. 0 when someone else pays."
    ))]
    pub active_backups: f64,
    #[zod(int().describe(
        "Storage this user pays for now, in bytes, including their family members'. 0 when someone else pays."
    ))]
    pub billable_bytes: f64,
    #[zod(.describe("The family's owner, when someone else pays for this account"))]
    pub payer: Option<BillingPayer>,
    #[zod(.describe("When the family this user left today stops paying for their backups"))]
    pub covered_until: Option<JsDate>,
    #[zod(StorageAllowance::schema()
        .nullable()
        .describe("Free storage covering all current usage without a subscription."))]
    pub entitlement: Option<CurrentEntitlement>,
    #[model(undefined)]
    #[zod(StorageBalance::schema().optional())]
    pub storage_credits: Option<StorageBalance>,
    #[model(undefined)]
    #[zod(StorageAllowance::schema()
        .optional()
        .describe("Limited storage available without a subscription, including when over quota."))]
    pub storage_allowance: Option<CurrentEntitlement>,
    #[model(undefined)]
    #[zod(SubscriptionStorageAllowance::schema()
        .optional()
        .describe("Larger allowance available with a subscription. Replaces the subscription-free allowance."))]
    pub subscription_entitlement: Option<SubscriptionStorageAllowance>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingUsagePeriod {
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub usage: Vec<BillingUsageDay>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(codec)]
pub struct BillingUsageDto {
    #[zod(.describe("Billing periods with recorded usage, newest first"))]
    pub periods: Vec<BillingUsagePeriod>,
}
