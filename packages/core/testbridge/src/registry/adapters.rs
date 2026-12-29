//! Gives the functions that are generic in Rust, and the values a TypeScript module exports, a form JavaScript can use.

use async_trait::async_trait;
use component::bridge::{Outgoing, Target, call, call_async, unwind};
use component::{Callback, Error, Model, Result, SyncCallback, ToJs, js_function};
use db::{Db, FromRow};
use http_server::schema::Zod;
use js_compat::{JsObject, JsValue};
use yucca_api::constants::*;
use yucca_api::enums::{self, DatabaseLock};
use yucca_api::schema::tables::*;
use yucca_api::utils::clerk_import::{
    ClerkImportPlan, ClerkImportResult, ClerkPasswordInput, ClerkUserInput, ClerkUserStore, CreatedClerkUser,
};
use yucca_api::utils::pagination::CursorPage;
use yucca_api::utils::repository::Owned;
use yucca_api::utils::sub_remap::{SubMapping, SubRemapOptions, SubRemapPlan, SubStore};
use yucca_api::utils::{self, settings};
use yucca_api::{dto, schema};

struct JsStore(Target);

impl From<JsValue> for JsStore {
    fn from(store: JsValue) -> Self {
        let reference = store.as_object().and_then(|store| store.origin().reference());
        Self(reference.map_or(Target::Missing, Target::Object))
    }
}

#[async_trait]
impl SubStore for JsStore {
    async fn get_all_subs(&self) -> Result<Vec<String>> {
        call_async(self.0, "getAllSubs", Outgoing::default()).await
    }

    async fn update_sub(&self, from: &str, to: &str) -> Result<()> {
        let arguments = Outgoing::default().argument(&from.to_owned()).argument(&to.to_owned());
        call_async(self.0, "updateSub", arguments).await
    }
}

#[async_trait]
impl ClerkUserStore for JsStore {
    async fn create_user(&self, user: ClerkUserInput) -> Result<CreatedClerkUser> {
        call_async(self.0, "createUser", Outgoing::default().argument(&user)).await
    }

    async fn update_password(&self, id: &str, password: ClerkPasswordInput) -> Result<()> {
        let arguments = Outgoing::default().argument(&id.to_owned()).argument(&password);
        call_async(self.0, "updatePassword", arguments).await
    }
}

#[derive(Clone, Copy, Default, Model)]
pub struct TransactionOptions {
    #[model(optional)]
    pub retry_deadlocks: Option<bool>,
}

#[js_function]
pub async fn in_transaction(
    db: Db,
    operation: Callback<(Db,), JsValue>,
    #[js(optional)] options: Option<TransactionOptions>,
) -> Result<JsValue> {
    let bound = |trx| operation.call((trx,));
    if options.unwrap_or_default().retry_deadlocks == Some(true) {
        return db.in_transaction_retrying_deadlocks(bound).await;
    }
    db.in_transaction(bound).await
}

struct Row(JsValue);

impl Owned for Row {
    fn user_id(&self) -> &str {
        self.0.get("userId").and_then(JsValue::as_str).unwrap_or_default()
    }
}

#[js_function]
pub fn chunked(items: Vec<JsValue>, size: Option<usize>) -> Vec<Vec<JsValue>> {
    utils::chunked::chunked(&items, size).map(<[JsValue]>::to_vec).collect()
}

#[js_function]
pub fn to_cursor_page(
    rows: Vec<JsValue>,
    limit: f64,
    get_cursor: SyncCallback<(JsValue,), String>,
) -> Result<CursorPage<JsValue>> {
    let page = utils::pagination::to_cursor_page(rows, limit, "id", |row| unwind(get_cursor.call((row.clone(),))));
    page.or_else(|_| {
        let next_cursor = get_cursor.call((JsValue::Undefined,))?;
        Ok(CursorPage { items: Vec::new(), next_cursor: Some(next_cursor) })
    })
}

#[js_function]
pub fn ensure_owned(repository: Option<JsValue>, user_id: &str, id: &str) -> Result<JsValue> {
    utils::repository::ensure_owned(repository.map(Row), user_id, id).map(|Row(repository)| repository)
}

#[js_function]
pub async fn remap_subs(store: JsValue, mappings: Vec<SubMapping>, options: SubRemapOptions) -> Result<SubRemapPlan> {
    utils::sub_remap::remap_subs(&JsStore::from(store), &mappings, options).await
}

#[js_function]
pub async fn run_clerk_import(store: JsValue, plan: ClerkImportPlan) -> ClerkImportResult {
    utils::clerk_import::run_clerk_import(&JsStore::from(store), plan).await
}

/// The Stripe SDK gives an instance of its Decimal class where the Stripe API, and so the Rust port, gives a string.
#[js_function]
pub fn to_megabyte_months(terabyte_months: JsValue) -> Result<f64> {
    let reference = terabyte_months.as_object().and_then(|decimal| decimal.origin().reference());
    let terabyte_months = match reference {
        Some(decimal) => call::<String>(Target::Object(decimal), "toString", Outgoing::default())?.into(),
        None => terabyte_months,
    };
    Ok(utils::usage_math::to_megabyte_months(&terabyte_months))
}

fn openapi(options: utils::openapi::OpenApiOptions) -> JsObject {
    JsObject::new()
        .with("title", options.title)
        .with("description", options.description)
        .with("outputPath", options.output_path)
}

#[js_function]
pub fn exported_values() -> JsObject {
    JsObject::new()
        .with("BILLING_GRACE_PERIOD_DAYS", BILLING_GRACE_PERIOD_DAYS as f64)
        .with("BILLING_RETENTION_DAYS", BILLING_RETENTION_DAYS as f64)
        .with("BILLING_DELETION_DAYS", BILLING_DELETION_DAYS as f64)
        .with("BILLING_REMINDER_DAYS", BILLING_REMINDER_DAYS.to_vec().to_js())
        .with("BILLING_NOTICE_LOOKBACK_DAYS", BILLING_NOTICE_LOOKBACK_DAYS as f64)
        .with("PAYMENT_PENDING_MS", PAYMENT_PENDING_MS as f64)
        .with("IP_CONFIRMATION_MS", IP_CONFIRMATION_MS as f64)
        .with("RECONCILE_DAYS", RECONCILE_DAYS as f64)
        .with("PAID_AT_BACKFILL_LIMIT", PAID_AT_BACKFILL_LIMIT as f64)
        .with("NEVER_METERED", NEVER_METERED)
        .with("STRIPE_MAX_EVENT_AGE_DAYS", STRIPE_MAX_EVENT_AGE_DAYS as f64)
        .with("STRIPE_DECIMAL_PLACES", f64::from(STRIPE_DECIMAL_PLACES))
        .with("PRICE_UNIT", PRICE_UNIT)
        .with("MB", MB)
        .with("MB_PER_TB", MB_PER_TB)
        .with("SECONDS_PER_MONTH", SECONDS_PER_MONTH)
        .with("INVITE_TTL", INVITE_TTL_MS as f64)
        .with("REGION_GROUPINGS", REGION_GROUPINGS.map(JsValue::from).to_vec())
        .with("DEFAULT_BACKUP_NOTIFICATIONS", DEFAULT_BACKUP_NOTIFICATIONS.to_js())
        .with("INVITE_SOURCES", INVITE_SOURCES.map(JsValue::from).to_vec())
        .with("INVITE_STATES", INVITE_STATES.map(JsValue::from).to_vec())
        .with("API_OPENAPI", openapi(API_OPENAPI))
        .with("ADMIN_OPENAPI", openapi(ADMIN_OPENAPI))
        .with("CHECKOUT_COUNTRIES", utils::country::CHECKOUT_COUNTRIES.to_js())
        .with("CREDIT_MINIMUM", utils::storage_credit::CREDIT_MINIMUM)
        .with("DEFAULT_CONFIG", settings::default_config().to_js())
        .with("RUNNING_BACKUP_PATIENCE_MS", utils::backup_schedule::RUNNING_BACKUP_PATIENCE_MS as f64)
        .with("SUCCESSFUL_BACKUP_STATUSES", utils::backup_schedule::SUCCESSFUL_BACKUP_STATUSES.to_vec().to_js())
}

macro_rules! enums {
    ($($name:literal => $kind:path,)*) => {
        JsObject::new()$(.with($name, <$kind>::VALUES.iter().map(|value| value.as_str().into()).collect::<Vec<JsValue>>()))*
    };
}

#[js_function]
pub fn exported_enums() -> JsObject {
    enums! {
        "CookieName" => enums::CookieName,
        "AdminCookieName" => enums::AdminCookieName,
        "JwtAudience" => enums::JwtAudience,
        "MetadataKey" => enums::MetadataKey,
        "ApiTokenScope" => enums::ApiTokenScope,
        "DeviceFlowEventType" => enums::DeviceFlowEventType,
        "DeviceFlowFailureReason" => enums::DeviceFlowFailureReason,
        "DeviceFlowPollStatus" => enums::DeviceFlowPollStatus,
        "BillingStaffAction" => enums::BillingStaffAction,
        "AuditAction" => schema::enums::AuditAction,
        "BackupNotificationFrequency" => schema::enums::BackupNotificationFrequency,
        "BackupStatus" => schema::enums::BackupStatus,
        "TicketAction" => schema::enums::TicketAction,
        "BillingInactiveReason" => schema::enums::BillingInactiveReason,
        "BillingProviderName" => schema::enums::BillingProviderName,
        "BillingRoute" => schema::enums::BillingRoute,
        "BillingStatus" => schema::enums::BillingStatus,
        "BillingNoticeKind" => schema::enums::BillingNoticeKind,
        "BillingEvidenceSource" => schema::enums::BillingEvidenceSource,
    }
    .with("DatabaseLock", DatabaseLock::ALL.map(|lock| JsValue::from(lock.id())).to_vec())
}

macro_rules! rows {
    ($table:ident, $row:ident, { $($name:literal => $kind:path,)* }) => {
        match $table {
            $($name => Ok(<$kind>::from_row($row)?.to_js()),)*
            _ => Err(Error::plain(format!("There is no table {}", $table))),
        }
    };
}

#[js_function]
pub fn read_row(table: &str, columns: JsObject) -> Result<JsValue> {
    let (names, values): (Vec<_>, Vec<_>) = columns.into_entries().unzip();
    let row = db::Row { columns: names.into(), values };
    rows!(table, row, {
        "announcements" => announcement::Announcement,
        "apiTokens" => api_token::ApiToken,
        "auditLog" => audit_log::AuditLog,
        "backupNotificationPreferences" => backup_notification_preferences::BackupNotificationPreferences,
        "billingAccounts" => billing_account::BillingAccount,
        "billingAccountInvites" => billing_account_invite::BillingAccountInvite,
        "billingAccountMembers" => billing_account_member::BillingAccountMember,
        "billingAccountMemberHistory" => billing_account_member_history::BillingAccountMemberHistory,
        "billingCheckouts" => billing_checkout::BillingCheckout,
        "billingCustomers" => billing_customer::BillingCustomer,
        "billingEntitlements" => billing_entitlement::BillingEntitlement,
        "billingNotices" => billing_notice::BillingNotice,
        "billingProviderEvents" => billing_provider_event::BillingProviderEvent,
        "billingStatements" => billing_statement::BillingStatement,
        "billingStatusChanges" => billing_status_change::BillingStatusChange,
        "billingSubscriptions" => billing_subscription::BillingSubscription,
        "billingTaxEvidence" => billing_tax_evidence::BillingTaxEvidence,
        "billingUsageRecords" => billing_usage_record::BillingUsageRecord,
        "connections" => connection::Connection,
        "connectionBackupNotificationPreferences" => connection_backup_notification_preferences::ConnectionBackupNotificationPreferences,
        "connectionMetrics" => connection_metrics::ConnectionMetrics,
        "discordInviteBatches" => discord_invite_batch::DiscordInviteBatch,
        "discordLinks" => discord_link::DiscordLink,
        "discordLinkRequests" => discord_link_request::DiscordLinkRequest,
        "discordTickets" => discord_ticket::DiscordTicket,
        "discordTicketFeatureGrants" => discord_ticket_feature_grant::DiscordTicketFeatureGrant,
        "emailCampaigns" => email_campaign::EmailCampaign,
        "emailCampaignRecipients" => email_campaign_recipient::EmailCampaignRecipient,
        "emailSuppressions" => email_suppression::EmailSuppression,
        "inviteCodes" => invite_code::InviteCode,
        "inviteCodeRedemptions" => invite_code_redemption::InviteCodeRedemption,
        "repositories" => repository::Repository,
        "repositoryMeter" => repository_meter::RepositoryMeter,
        "repositoryMeterHistory" => repository_meter_history::RepositoryMeterHistory,
        "repositoryMetrics" => repository_metrics::RepositoryMetrics,
        "repositoryMetricsHistory" => repository_metrics_history::RepositoryMetricsHistory,
        "repositorySchedules" => repository_schedule::RepositorySchedule,
        "sessions" => session::Session,
        "settings" => schema::tables::settings::Settings,
        "storageCredits" => storage_credit::StorageCredit,
        "storageCreditDays" => storage_credit::StorageCreditDay,
        "storageCreditDebits" => storage_credit::StorageCreditDebit,
        "storageOffers" => storage_offer::StorageOffer,
        "storageOfferClaims" => storage_offer_claim::StorageOfferClaim,
        "storageOfferGrantHistory" => storage_offer_grant_history::StorageOfferGrantHistory,
        "supportLogSessions" => support_log_session::SupportLogSession,
        "supportLogSessionReports" => support_log_session_report::SupportLogSessionReport,
        "testingGroups" => testing_group::TestingGroup,
        "testingGroupInviteLinks" => testing_group_invite_link::TestingGroupInviteLink,
        "testingGroupMembers" => testing_group_member::TestingGroupMember,
        "tickets" => ticket::Ticket,
        "users" => user::User,
        "userAllowlist" => user_allowlist::UserAllowlist,
        "userFeatureFlagOverride" => user_feature_flag_override::UserFeatureFlagOverride,
    })
}

#[js_function]
pub fn parse_with(name: &str, input: JsValue) -> Result<JsValue> {
    let schema = match name {
        "configOverrides" => settings::config_overrides_schema(),
        "cursorPagination" => dto::pagination::CursorPaginationDto::schema(),
        "sortOrder" => dto::pagination::SortOrder::schema(),
        "api.cursorPagination" => dto::api::pagination::CursorPaginationDto::schema(),
        "deviceConnectionName" => dto::api::auth::device_connection_name().optional(),
        _ => return Err(Error::plain(format!("There is no schema {name}"))),
    };
    schema.parse(input).map_err(|error| utils::js::from_zod_error(&error))
}
