mod adapters;
mod dtos;

use component::bridge::{ClassInfo, Member, Registered};

macro_rules! components {
    ($($($alias:literal =>)? $class:path,)*) => {
        const CLASSES: &[ClassInfo] = &[$(ClassInfo { $(name: $alias,)? ..<$class as Registered>::INFO },)*];
    };
}

macro_rules! modules {
    ($($name:literal => $path:path => [$($function:ident),* $(,)?],)*) => {
        const MODULES: &[(&str, &[Member])] = &[$(($name, {
            use $path as module;
            &[$(module::$function::MEMBER,)*]
        }),)*];
    };
}

components! {
    backups_shared::email::EmailRepository,
    backups_shared::jwt::JwtRepository,
    telemetry::Counter,
    telemetry::Gauge,
    telemetry::LoggerRepository,
    telemetry::MetricService,
    telemetry::WideContextRepository,
    yucca_api::repositories::admin_oidc::AdminOidcRepository,
    yucca_api::repositories::announcement::AnnouncementRepository,
    yucca_api::repositories::api_token::ApiTokenRepository,
    yucca_api::repositories::api_token_cache::ApiTokenCacheRepository,
    yucca_api::repositories::backup_notification::BackupNotificationRepository,
    yucca_api::repositories::beta_invites::BetaInvitesRepository,
    yucca_api::repositories::billing::BillingRepository,
    yucca_api::repositories::billing_account::BillingAccountRepository,
    yucca_api::repositories::billing_customer::BillingCustomerRepository,
    yucca_api::repositories::billing_dashboard::BillingDashboardRepository,
    yucca_api::repositories::billing_entitlement::BillingEntitlementRepository,
    yucca_api::repositories::billing_metrics::BillingMetricsRepository,
    yucca_api::repositories::billing_notice::BillingNoticeRepository,
    yucca_api::repositories::billing_provider_stripe::BillingProviderStripeRepository,
    yucca_api::repositories::billing_subscription::BillingSubscriptionRepository,
    yucca_api::repositories::billing_usage::BillingUsageRepository,
    yucca_api::repositories::clerk::ClerkRepository,
    yucca_api::repositories::columbo::ColumboRepository,
    yucca_api::repositories::connection::ConnectionRepository,
    yucca_api::repositories::connection_metrics::ConnectionMetricsRepository,
    yucca_api::repositories::crypto::CryptoRepository,
    yucca_api::repositories::database::DatabaseRepository,
    yucca_api::repositories::discord::DiscordRepository,
    yucca_api::repositories::discord_invite::DiscordInviteRepository,
    yucca_api::repositories::discord_link::DiscordLinkRepository,
    yucca_api::repositories::email_audience::EmailAudienceRepository,
    yucca_api::repositories::email_campaign::EmailCampaignRepository,
    yucca_api::repositories::email_suppression::EmailSuppressionRepository,
    yucca_api::repositories::feature_flag::FeatureFlagRepository,
    yucca_api::repositories::futo_backups_bot::FutoBackupsBotRepository,
    yucca_api::repositories::invite_code::InviteCodeRepository,
    yucca_api::repositories::meter::MeterRepository,
    yucca_api::repositories::oidc::OidcRepository,
    yucca_api::repositories::repository::RepositoryRepository,
    yucca_api::repositories::repository_metrics::RepositoryMetricsRepository,
    yucca_api::repositories::repository_metrics_history::RepositoryMetricsHistoryRepository,
    yucca_api::repositories::repository_schedule::RepositoryScheduleRepository,
    yucca_api::repositories::restic_jwt::ResticJwtRepository,
    yucca_api::repositories::rgw::RgwRepository,
    yucca_api::repositories::rgw_fleet::RgwFleetRepository,
    yucca_api::repositories::session::SessionRepository,
    yucca_api::repositories::settings::SettingsRepository,
    yucca_api::repositories::storage::StorageRepository,
    yucca_api::repositories::storage_credit::StorageCreditRepository,
    yucca_api::repositories::storage_offer::StorageOfferRepository,
    yucca_api::repositories::support_log_session::SupportLogSessionRepository,
    yucca_api::repositories::testing_group::TestingGroupRepository,
    yucca_api::repositories::ticket::TicketRepository,
    yucca_api::repositories::topology::TopologyRepository,
    yucca_api::repositories::user::UserRepository,
    yucca_api::repositories::user_allowlist::UserAllowlistRepository,
    yucca_api::services::admin::allowlist::AllowlistService,
    "admin.AnnouncementService" => yucca_api::services::admin::announcement::AnnouncementService,
    "admin.AuthService" => yucca_api::services::admin::auth::AuthService,
    yucca_api::services::admin::billing_admin::BillingAdminService,
    yucca_api::services::admin::billing_dashboard::BillingDashboardService,
    yucca_api::services::admin::billing_entitlement::BillingEntitlementService,
    yucca_api::services::admin::columbo::ColumboService,
    yucca_api::services::admin::discord_invite::DiscordInviteService,
    yucca_api::services::admin::features::FeaturesService,
    yucca_api::services::admin::invite_code::InviteCodeService,
    "admin.RepositoryService" => yucca_api::services::admin::repository::RepositoryService,
    "admin.SessionService" => yucca_api::services::admin::session::SessionService,
    yucca_api::services::admin::settings::SettingsService,
    yucca_api::services::admin::stats::StatsService,
    "admin.TestingGroupService" => yucca_api::services::admin::testing_group::TestingGroupService,
    yucca_api::services::admin::user::UserService,
    yucca_api::services::api::announcement::AnnouncementService,
    yucca_api::services::api::api_token::ApiTokenService,
    yucca_api::services::api::auth::AuthService,
    yucca_api::services::api::backup_notification::BackupNotificationService,
    yucca_api::services::api::billing_checkout::BillingCheckoutService,
    yucca_api::services::api::connection::ConnectionService,
    yucca_api::services::api::discord::DiscordService,
    yucca_api::services::api::email_preferences::EmailPreferencesService,
    yucca_api::services::api::family::FamilyService,
    yucca_api::services::api::meta::MetaService,
    yucca_api::services::api::metrics::MetricsService,
    yucca_api::services::api::repository::RepositoryService,
    yucca_api::services::api::session::SessionService,
    yucca_api::services::api::support_log::SupportLogService,
    yucca_api::services::api::testing_group::TestingGroupService,
    yucca_api::services::billing::BillingService,
    yucca_api::services::billing_subscription::BillingSubscriptionService,
    yucca_api::services::billing_usage::BillingUsageService,
    yucca_api::services::database::DatabaseService,
    yucca_api::services::email::EmailService,
    yucca_api::services::storage_grant_email::StorageGrantEmailService,
    yucca_api::services::storage_offer::StorageOfferService,
    yucca_api::services::topology::TopologyService,
    yucca_api::services::worker::account_deletion::AccountDeletionService,
    yucca_api::services::worker::backup_overdue::BackupOverdueService,
    yucca_api::services::worker::beta_invites::BetaInvitesService,
    yucca_api::services::worker::billing_metrics::BillingMetricsService,
    yucca_api::services::worker::billing_notice::BillingNoticeService,
    yucca_api::services::worker::billing_usage_job::BillingUsageJobService,
    yucca_api::services::worker::email_scheduler::EmailSchedulerService,
    yucca_api::services::worker::invite_metrics::InviteMetricsService,
    "worker.MetricsService" => yucca_api::services::worker::metrics::MetricsService,
    yucca_api::services::worker::storage_offer_email::StorageOfferEmailService,
    yucca_api::services::worker::ticket_cleanup::TicketCleanupService,
}

modules! {
    "env" => yucca_api::env => [parse_env, parse_jwt_keys],
    "env.api" => yucca_api::env::api => [parse_api_env],
    "env.admin" => yucca_api::env::admin => [parse_admin_env],
    "env.worker" => yucca_api::env::worker => [parse_worker_env],
    "apiToken" => yucca_api::utils::api_token => [has_scope, normalize_scopes, require_session],
    "apiToken.service" => yucca_api::services::api::api_token => [is_api_token],
    "auth.service" => yucca_api::services::api::auth => [client_info],
    "backupSchedule" => yucca_api::utils::backup_schedule => [
        is_valid_schedule, next_run_after, overdue_reference, overdue_since, overdue_cause, normalize_schedules,
    ],
    "billing" => yucca_api::utils::billing => [
        route_for_country, is_open, is_ending_period, is_charge_due, is_payment_failed, is_billing_required,
        estimate_monthly_cost, has_active_subscription, is_backup_allowed, due_billing_reminder,
    ],
    "billingEntitlement" => yucca_api::repositories::billing_entitlement => [count_entitled_users],
    "clerkImport" => yucca_api::utils::clerk_import => [
        parse_zitadel_export, get_password_hasher, to_clerk_user_input, get_password_hashes, plan_clerk_import,
    ],
    "connectionsMath" => yucca_api::utils::connections_math => [evaluate_connections_math, is_valid_connections_math],
    "country" => yucca_api::utils::country => [current_region_code, is_checkout_country, country_name],
    "database" => yucca_api::utils::database => [is_unique_violation],
    "email" => yucca_api::utils::email => [
        format_email_timestamp, format_email_bytes, format_email_money, format_email_card,
    ],
    "entitlement" => yucca_api::utils::entitlement => [
        chargeable_bytes, waives_minimum, is_covered, entitlement_end, entitlement_during, entitlement_at,
        allowances_at,
    ],
    "exceptions" => yucca_api::utils::exceptions => [to_http_error],
    "exceptions.classes" => yucca_api::utils::exceptions => [
        feature_not_enabled, unsupported_connection_type, connection_owns_repositories,
        connection_has_write_once_repositories, ticket_required, repository_not_found,
    ],
    "invite-code" => yucca_api::utils::invite_code => [generate_invite_code],
    "invite-token" => yucca_api::utils::invite_token => [generate_invite_token],
    "pagination" => yucca_api::utils::pagination => [resolve_limit],
    "redirect" => yucca_api::utils::redirect => [is_in_app_path],
    "settings" => yucca_api::utils::settings => [parse_settings_scope],
    "storageCredit" => yucca_api::utils::storage_credit => [
        new_credit_period, period_days, measure_credit_usage, fund_subscription, remaining_coverage,
    ],
    "storageCredit.repository" => yucca_api::repositories::storage_credit => [issue_credit],
    "storageOffer" => yucca_api::repositories::storage_offer => [revision, is_open],
    "stripe" => yucca_api::utils::stripe => [
        subscription_status, to_billing_status, from_unix, decline_reason, is_not_found, ensure_confirmation_token,
        metadata_sub_of, create_idempotency_key, checkout_session_params, id_of, is_for_product, subject_of,
    ],
    "subRemap" => yucca_api::utils::sub_remap => [parse_sub_mappings, reverse_sub_mappings, plan_sub_remap],
    "svix" => yucca_api::utils::svix => [verify_svix_signature],
    "topology" => yucca_api::repositories::topology => [parse_topology],
    "usageMath" => yucca_api::utils::usage_math => [
        to_terabyte_months, price_per_megabyte_month, day_megabyte_months,
        amount_for_megabyte_months, to_utc_day, to_usage_record, format_utc_day, start_of_utc_day, add_utc_days,
        first_usage_day_from, utc_days_between, sum_megabyte_months, billed_megabyte_months, charged_megabyte_months,
    ],
    "chunked.generic" => adapters => [chunked],
    "clerkImport.generic" => adapters => [run_clerk_import],
    "pagination.generic" => adapters => [to_cursor_page],
    "repository.generic" => adapters => [ensure_owned],
    "subRemap.generic" => adapters => [remap_subs],
    "transaction.generic" => adapters => [in_transaction],
    "usageMath.generic" => adapters => [to_megabyte_months],
    "dto.email" => yucca_api::dto::api::email => [parse_resend_webhook_event],
    "dtos" => dtos => [
        dto_names, validate_dto, serialize_dto, validate_typed_dto, serialize_typed_dto, dto_document,
    ],
    "values" => adapters => [exported_values, exported_enums, parse_with, read_row],
}

#[cfg(feature = "probe")]
use crate::probe::{CLASSES as PROBE_CLASSES, MODULES as PROBE_MODULES};
#[cfg(not(feature = "probe"))]
const PROBE_CLASSES: &[ClassInfo] = &[];
#[cfg(not(feature = "probe"))]
const PROBE_MODULES: &[(&str, &[Member])] = &[];

pub fn classes() -> impl Iterator<Item = &'static ClassInfo> {
    CLASSES.iter().chain(PROBE_CLASSES)
}

pub fn modules() -> impl Iterator<Item = &'static (&'static str, &'static [Member])> {
    MODULES.iter().chain(PROBE_MODULES)
}

pub fn class(name: &str) -> &'static ClassInfo {
    classes().find(|class| class.name == name).unwrap_or_else(|| panic!("{name} is not in registry.rs"))
}

pub fn members(owner: &str) -> &'static [Member] {
    classes()
        .find(|class| class.name == owner)
        .map(|class| class.members)
        .or_else(|| modules().find(|(name, _)| *name == owner).map(|(_, members)| *members))
        .unwrap_or_else(|| panic!("{owner} is not in registry.rs"))
}
