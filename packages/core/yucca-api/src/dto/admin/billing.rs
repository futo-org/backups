use backups_shared::storage_grant::StorageGrantTemplate;
use component::{Model, Row};
use http_server::schema::{Schema, Zod, boolean, enumeration, int, string, url, uuid};
use js_compat::{JsDate, JsValue};

use crate::dto::billing::StorageBalance;
use crate::schema::enums::{
    BillingInactiveReason, BillingNoticeKind, BillingProviderName, BillingRoute, BillingStatus,
};

const MAX_FREE_GIGABYTES: f64 = 9_007_199.0;
const DOMAIN_PATTERN: &str = r"^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$";
const MINIMUM_MESSAGE: &str = "Keeping the base price requires a subscription";

pub(crate) fn staff_reason() -> Schema {
    string().trim().min(1).error("Enter a reason").max(500)
}

pub(crate) fn free_gigabytes() -> Schema {
    int().positive().max(MAX_FREE_GIGABYTES)
}

pub(crate) fn keeps_valid_minimum(grant: &JsValue) -> bool {
    let is_true = |key| grant.get(key).and_then(JsValue::as_bool) == Some(true);
    !is_true("keepMinimum") || is_true("requiresSubscription")
}

fn requires_subscription() -> Schema {
    boolean().optional().describe("Only discount storage while the payer is subscribed. Defaults to false.")
}

fn keep_minimum() -> Schema {
    boolean()
        .optional()
        .describe("Keep the base plan charge and add this storage to the plan. Requires a subscription.")
}

fn ends_at() -> Schema {
    JsDate::schema().nullable().describe("When storage stops being free; null keeps it free forever")
}

fn domain() -> Schema {
    let without_at = |domain: JsValue| match domain.as_str().and_then(|domain| domain.strip_prefix('@')) {
        Some(stripped) => stripped.into(),
        None => domain,
    };
    string()
        .trim()
        .to_lower_case()
        .transform(without_at)
        .pipe(string().regex(DOMAIN_PATTERN, "").error("Enter a domain"))
}

#[derive(Clone, Debug, Model, Zod)]
#[zod(unnamed)]
pub struct UserBillingSubscription {
    pub status: BillingStatus,
    pub route: BillingRoute,
    pub current_period_end: JsDate,
    pub cancel_at: Option<JsDate>,
    pub ended_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, Row, Zod)]
#[zod(unnamed)]
pub struct UserBillingUsage {
    pub day: JsDate,
    pub megabyte_months: f64,
    pub reported_at: Option<JsDate>,
    pub report_attempts: f64,
    pub last_report_error: Option<String>,
}

#[derive(Clone, Debug, Model, Row, Zod)]
#[zod(unnamed)]
pub struct UserBillingStatement {
    pub provider_invoice_id: String,
    pub status: String,
    pub total: f64,
    pub currency: String,
    pub period_end: JsDate,
}

#[derive(Clone, Debug, Model, Row, Zod)]
#[zod(unnamed)]
pub struct UserBillingStatusChange {
    #[zod(uuid())]
    pub id: String,
    pub to_status: BillingStatus,
    pub reason: String,
    pub changed_at: JsDate,
}

#[derive(Clone, Debug, Model, Row, Zod)]
#[zod(unnamed)]
pub struct UserBillingProviderEvent {
    pub provider_event_id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub occurred_at: JsDate,
}

#[derive(Clone, Debug, Model, Zod)]
#[zod(unnamed)]
pub struct UserBilling {
    pub provider: BillingProviderName,
    pub provider_customer_id: String,
    pub subscription: Option<UserBillingSubscription>,
    pub usage: Vec<UserBillingUsage>,
    pub statements: Vec<UserBillingStatement>,
    pub status_changes: Vec<UserBillingStatusChange>,
    pub provider_events: Vec<UserBillingProviderEvent>,
}

#[derive(Clone, Debug, Model, Zod)]
pub struct UserBillingResponseDto {
    pub billing: Option<UserBilling>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserBillingReasonDto {
    #[zod(staff_reason())]
    pub reason: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserBillingCancelDto {
    #[zod(staff_reason())]
    pub reason: String,
    #[zod(.describe("End now instead of at the end of the period"))]
    pub immediately: bool,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserBillingProviderUrlDto {
    #[zod(url())]
    pub url: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingEntitlementDto {
    #[zod(uuid())]
    pub id: String,
    #[zod(uuid().nullable())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub domain: Option<String>,
    #[zod(free_gigabytes().nullable())]
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    #[zod(.describe("Null when it never ends"))]
    pub ends_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub revoked_by: Option<String>,
    pub reason: String,
    pub created_by: String,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict, .refine(keeps_valid_minimum).error(MINIMUM_MESSAGE))]
pub struct UserBillingEntitlementCreateDto {
    #[model(optional)]
    #[zod(requires_subscription())]
    pub requires_subscription: Option<bool>,
    #[model(optional)]
    #[zod(keep_minimum())]
    pub keep_minimum: Option<bool>,
    #[zod(ends_at())]
    pub ends_at: Option<JsDate>,
    #[zod(staff_reason())]
    pub reason: String,
    #[model(optional)]
    #[zod(enumeration(StorageGrantTemplate::ALL)
        .optional()
        .describe("Send this message to the user. Omit to grant silently."))]
    pub email_template: Option<String>,
    #[model(optional)]
    #[zod(free_gigabytes().optional().describe("Whole GB of free storage. Omit for unlimited storage."))]
    pub free_gigabytes: Option<f64>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
pub enum GrantEmailStatus {
    Queued,
    Skipped,
    Failed,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserBillingEntitlementCreatedDto {
    #[zod(uuid())]
    pub id: String,
    #[zod(uuid().nullable())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub domain: Option<String>,
    #[zod(free_gigabytes().nullable())]
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    #[zod(.describe("Null when it never ends"))]
    pub ends_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub revoked_by: Option<String>,
    pub reason: String,
    pub created_by: String,
    pub created_at: JsDate,
    #[model(optional)]
    #[zod(.describe("Outcome of the requested email. Omitted for silent grants."))]
    pub email_status: Option<GrantEmailStatus>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict, .refine(keeps_valid_minimum).error(MINIMUM_MESSAGE))]
pub struct BillingDomainEntitlementCreateDto {
    #[model(optional)]
    #[zod(requires_subscription())]
    pub requires_subscription: Option<bool>,
    #[model(optional)]
    #[zod(keep_minimum())]
    pub keep_minimum: Option<bool>,
    #[zod(ends_at())]
    pub ends_at: Option<JsDate>,
    #[zod(staff_reason())]
    pub reason: String,
    #[zod(domain())]
    pub domain: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingEntitlementListDto {
    pub entitlements: Vec<BillingEntitlementDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct CurrentStorageAllowance {
    pub ends_at: Option<JsDate>,
    #[model(optional)]
    #[zod(free_gigabytes().optional())]
    pub free_gigabytes: Option<f64>,
    #[model(optional)]
    pub over_quota: Option<bool>,
    #[model(optional)]
    pub requires_subscription: Option<bool>,
    #[model(optional)]
    pub keep_minimum: Option<bool>,
    #[model(optional)]
    #[zod(free_gigabytes().optional())]
    pub minimum_waived_gigabytes: Option<f64>,
    #[model(optional)]
    pub minimum_waived_until: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserBillingEntitlementsDto {
    #[model(optional)]
    #[zod(StorageBalance::schema().optional())]
    pub storage_credits: Option<StorageBalance>,
    #[model(optional)]
    #[zod(uuid()
        .optional()
        .describe("When present, the family owner's grants determine current storage."))]
    pub family_owner_id: Option<String>,
    #[zod(.describe("This user's largest eligible free storage allowance, if any"))]
    pub current: Option<CurrentStorageAllowance>,
    #[zod(.describe("This user's own entitlements and their domain's"))]
    pub entitlements: Vec<BillingEntitlementDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(strict)]
pub struct StorageCreditIssueDto {
    #[zod(uuid())]
    pub request_id: String,
    #[zod(free_gigabytes())]
    pub gigabyte_months: f64,
    pub ends_at: Option<JsDate>,
    #[zod(staff_reason())]
    pub reason: String,
    #[model(optional)]
    #[zod(enumeration(StorageGrantTemplate::ALL).optional())]
    pub email_template: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct StorageCreditResultDto {
    #[zod(uuid())]
    pub id: String,
    pub created: bool,
    #[model(optional)]
    #[zod(enumeration(["queued", "failed", "skipped"]).optional())]
    pub email_status: Option<GrantEmailStatus>,
}

fn customer_id() -> Schema {
    uuid().nullable().describe("Null once the user is deleted")
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingList<T> {
    #[zod(.describe("Matching rows, of which at most the first page is listed"))]
    pub total: f64,
    pub items: Vec<T>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingSubscriptionCountsDto")]
pub struct BillingSubscriptionCounts {
    #[zod(.describe("Open subscriptions whose first payment has not completed"))]
    pub new: f64,
    pub active: f64,
    #[zod(.describe("Active subscriptions in their grace period after a failed payment"))]
    pub past_due: f64,
    pub inactive: f64,
    #[zod(.describe("Inactive because a payment failed"))]
    pub paused: f64,
    #[zod(.describe("Open subscriptions scheduled to cancel"))]
    pub cancelling: f64,
    pub ended_recently: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingCurrencyTotalsDto")]
pub struct BillingCurrencyTotals {
    pub currency: String,
    #[zod(.describe("Usage so far in open periods, minimums applied, in minor units"))]
    pub current_period_estimate: f64,
    pub outstanding: f64,
    pub outstanding_count: f64,
    pub paid_recently: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingOutstandingStatementDto")]
pub struct BillingOutstandingStatement {
    #[zod(customer_id())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub provider_invoice_id: String,
    pub status: String,
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub amount: f64,
    pub currency: String,
    pub document_url: Option<String>,
    pub payment_failed_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingPaymentFailureDto")]
pub struct BillingPaymentFailure {
    #[zod(customer_id())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    #[zod(uuid())]
    pub subscription_id: String,
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub currency: String,
    pub payment_failed_at: Option<JsDate>,
    #[zod(.describe("When backups pause unless the payment succeeds"))]
    pub pauses_at: Option<JsDate>,
    pub inactive_since: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingUnreportedUsageDto")]
pub struct BillingUnreportedUsage {
    #[zod(customer_id())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    #[zod(uuid())]
    pub subscription_id: String,
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub currency: String,
    pub days: f64,
    pub oldest_day: JsDate,
    pub report_attempts: f64,
    pub last_report_error: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingMeteringDto")]
pub struct BillingMetering {
    pub stale_after_days: f64,
    pub unreported_days: f64,
    pub stale_days: f64,
    pub failing_days: f64,
    pub oldest_unreported_day: Option<JsDate>,
    pub subscriptions: BillingList<BillingUnreportedUsage>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingCarriedOverDto")]
pub struct BillingCarriedOver {
    #[zod(customer_id())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    #[zod(uuid())]
    pub subscription_id: String,
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub currency: String,
    #[zod(.describe("Periods the balance has been carried"))]
    pub periods: f64,
    pub megabyte_months: f64,
    pub amount: f64,
    pub current_period_end: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingPeriodDto")]
pub struct BillingPeriod {
    #[zod(customer_id())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    #[zod(uuid())]
    pub subscription_id: String,
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub currency: String,
    pub current_period_end: JsDate,
    pub cancel_at: Option<JsDate>,
    pub ended_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingLastNotice {
    pub kind: BillingNoticeKind,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingRetentionDto")]
pub struct BillingRetention {
    #[zod(customer_id())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    #[zod(uuid())]
    pub subscription_id: String,
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub currency: String,
    pub stopped_at: JsDate,
    pub kept_until: JsDate,
    pub deleted_by: JsDate,
    pub last_notice: Option<BillingLastNotice>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingNoticeDto")]
pub struct BillingNotice {
    #[zod(customer_id())]
    pub user_id: Option<String>,
    pub email: Option<String>,
    #[zod(uuid())]
    pub id: String,
    pub kind: BillingNoticeKind,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingNoticeCount {
    pub kind: BillingNoticeKind,
    pub count: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingNotices {
    pub counts: Vec<BillingNoticeCount>,
    pub recent: BillingList<BillingNotice>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingOverviewDto {
    pub generated_at: JsDate,
    #[zod(.describe("Window of the \"recently\" figures"))]
    pub recent_days: f64,
    pub subscriptions: BillingSubscriptionCounts,
    pub customers: f64,
    #[zod(.describe("Users with a storage allowance through their current payer"))]
    pub entitled_users: f64,
    pub currencies: Vec<BillingCurrencyTotals>,
    pub outstanding: BillingList<BillingOutstandingStatement>,
    pub payment_failures: BillingList<BillingPaymentFailure>,
    pub metering: BillingMetering,
    pub carried_over: BillingList<BillingCarriedOver>,
    pub renewals: BillingList<BillingPeriod>,
    pub cancellations: BillingList<BillingPeriod>,
    pub retention: BillingList<BillingRetention>,
    pub notices: BillingNotices,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct BillingFailedCard {
    pub brand: String,
    pub last4: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "BillingPaymentFailureDetailDto")]
pub struct BillingPaymentFailureDetail {
    #[zod(uuid())]
    pub subscription_id: String,
    pub amount_due: f64,
    pub currency: String,
    pub reason: Option<String>,
    pub card: Option<BillingFailedCard>,
    pub needs_authentication: bool,
    pub payment_url: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct BillingPaymentFailureDetailsDto {
    #[zod(.describe("False when the provider is not configured, so nothing was looked up"))]
    pub enabled: bool,
    #[zod(.describe("Subscriptions whose details the provider failed to return"))]
    pub unavailable: f64,
    pub items: Vec<BillingPaymentFailureDetail>,
}
