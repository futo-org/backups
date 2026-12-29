use async_trait::async_trait;
use backups_shared::email::EmailRepository;
use backups_shared::jwt::{JwtDuration, JwtKeys, JwtRepository};
use backups_shared::logger::LoggerRepository as MessageLogger;
use component::{Ctx, Model, Result};
use db::{Db, Postgres};
use http_server::server::Request;
use telemetry::{LoggerRepository, MetricService};

use super::{Access, MappedController, Providers, Scope, map};
use crate::constants::API_OPENAPI;
use crate::controllers::api::meta::MetaController;
use crate::controllers::api::session::SessionController;
use crate::env::ApiEnv;
use crate::middleware::auth::AuthGuard;
use crate::middleware::internal::InternalGuard;
use crate::repositories::announcement::AnnouncementRepository;
use crate::repositories::api_token::ApiTokenRepository;
use crate::repositories::api_token_cache::ApiTokenCacheRepository;
use crate::repositories::backup_notification::BackupNotificationRepository;
use crate::repositories::billing_account::BillingAccountRepository;
use crate::repositories::billing_customer::BillingCustomerRepository;
use crate::repositories::billing_entitlement::BillingEntitlementRepository;
use crate::repositories::billing_provider::BillingProviderRepository;
use crate::repositories::billing_subscription::BillingSubscriptionRepository;
use crate::repositories::billing_usage::BillingUsageRepository;
use crate::repositories::connection::ConnectionRepository;
use crate::repositories::crypto::CryptoRepository;
use crate::repositories::database::DatabaseRepository;
use crate::repositories::discord::DiscordRepository;
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::repositories::oidc::OidcRepository;
use crate::repositories::repository::RepositoryRepository;
use crate::repositories::repository_metrics::RepositoryMetricsRepository;
use crate::repositories::repository_metrics_history::RepositoryMetricsHistoryRepository;
use crate::repositories::repository_schedule::RepositoryScheduleRepository;
use crate::repositories::session::SessionRepository;
use crate::repositories::settings::SettingsRepository;
use crate::repositories::storage::StorageRepository;
use crate::repositories::storage_credit::StorageCreditRepository;
use crate::repositories::storage_offer::StorageOfferRepository;
use crate::repositories::support_log_session::SupportLogSessionRepository;
use crate::repositories::testing_group::TestingGroupRepository;
use crate::repositories::ticket::TicketRepository;
use crate::repositories::topology::TopologyRepository;
use crate::repositories::user::UserRepository;
use crate::services::api::announcement::AnnouncementService;
use crate::services::api::api_token::ApiTokenService;
use crate::services::api::auth::AuthService;
use crate::services::api::backup_notification::BackupNotificationService;
use crate::services::api::billing_checkout::BillingCheckoutService;
use crate::services::api::connection::ConnectionService;
use crate::services::api::discord::DiscordService;
use crate::services::api::email_preferences::EmailPreferencesService;
use crate::services::api::family::FamilyService;
use crate::services::api::meta::MetaService;
use crate::services::api::metrics::MetricsService;
use crate::services::api::repository::RepositoryService;
use crate::services::api::session::SessionService;
use crate::services::api::support_log::SupportLogService;
use crate::services::api::testing_group::TestingGroupService;
use crate::services::billing::BillingService;
use crate::services::billing_subscription::BillingSubscriptionService;
use crate::services::database::DatabaseService;
use crate::services::storage_offer::StorageOfferService;
use crate::services::topology::TopologyService;
use crate::utils::database::postgres_options;
use crate::utils::openapi::OpenApiOptions;

/// Each field has the name of its class: the test bridge takes them from the container of a Nest application.
#[derive(Clone, Debug, Model)]
#[model(bridge)]
pub struct ApiProviders {
    pub logger_repository: LoggerRepository,
    pub jwt_repository: JwtRepository,
    pub topology_repository: TopologyRepository,
    pub connection_repository: ConnectionRepository,
    pub crypto_repository: CryptoRepository,
    pub oidc_repository: OidcRepository,
    pub ticket_repository: TicketRepository,
    pub user_repository: UserRepository,
    pub repository_repository: RepositoryRepository,
    pub repository_schedule_repository: RepositoryScheduleRepository,
    pub session_repository: SessionRepository,
    pub api_token_repository: ApiTokenRepository,
    pub api_token_cache_repository: ApiTokenCacheRepository,
    pub support_log_session_repository: SupportLogSessionRepository,
    pub storage_offer_service: StorageOfferService,
    pub database_service: DatabaseService,
    pub meta_service: MetaService,
    pub topology_service: TopologyService,
    pub metrics_service: MetricsService,
    pub backup_notification_service: BackupNotificationService,
    pub connection_service: ConnectionService,
    pub session_service: SessionService,
    pub family_service: FamilyService,
    pub discord_service: DiscordService,
    pub testing_group_service: TestingGroupService,
    pub announcement_service: AnnouncementService,
    pub email_preferences_service: EmailPreferencesService,
    pub billing_service: BillingService,
    pub billing_checkout_service: BillingCheckoutService,
    pub billing_subscription_service: BillingSubscriptionService,
}

/// The services that Nest makes for every request, because they write to its wide context.
impl Scope<ApiProviders> {
    pub fn api_token_service(&self) -> ApiTokenService {
        let providers = &self.providers;
        ApiTokenService::new(
            self.ctx.clone(),
            providers.api_token_repository.clone(),
            providers.api_token_cache_repository.clone(),
            providers.crypto_repository.clone(),
            self.wide_context.clone(),
        )
    }

    pub fn auth_service(&self) -> AuthService {
        let providers = &self.providers;
        AuthService::new(
            self.ctx.clone(),
            providers.logger_repository.clone(),
            providers.oidc_repository.clone(),
            providers.user_repository.clone(),
            providers.crypto_repository.clone(),
            providers.session_repository.clone(),
            self.wide_context.clone(),
            providers.connection_repository.clone(),
            providers.ticket_repository.clone(),
            providers.repository_repository.clone(),
            self.api_token_service(),
        )
    }

    pub fn repository_service(&self) -> RepositoryService {
        let providers = &self.providers;
        RepositoryService::new(
            providers.jwt_repository.clone(),
            providers.repository_repository.clone(),
            self.wide_context.clone(),
            providers.connection_repository.clone(),
            providers.topology_repository.clone(),
            providers.billing_service.clone(),
            providers.repository_schedule_repository.clone(),
        )
    }

    pub fn support_log_service(&self) -> SupportLogService {
        let providers = &self.providers;
        SupportLogService::new(
            self.ctx.clone(),
            providers.support_log_session_repository.clone(),
            providers.jwt_repository.clone(),
            self.wide_context.clone(),
        )
    }
}

#[async_trait]
impl Providers for ApiProviders {
    const MODULE: &'static str = "ApiModule";
    const IMPORTS: &'static [&'static str] = &["KyselyModule", "DiscoveryModule", "ScheduleModule"];
    const OPENAPI: OpenApiOptions = API_OPENAPI;

    fn new(ctx: &Ctx) -> Result<Self> {
        let db = Db::new(Postgres::new(postgres_options(ctx)));
        let logger = LoggerRepository::new(ctx.clone());
        let messages = MessageLogger::new(ctx.clone());
        let metrics = MetricService::new(ctx.clone());
        let email = EmailRepository::new(ctx.clone())?;
        let env = ApiEnv::new(ctx);
        let jwt_keys = JwtKeys {
            es256_private_key: env.jwt_private_key(),
            hybrid_private_key: env.jwt_hybrid_private_key(),
            expires_in: JwtDuration::Text(env.jwt_expires_in()),
        };
        let jwt = JwtRepository::new(ctx.clone(), jwt_keys)?;
        let api_token_cache = ApiTokenCacheRepository::new(ctx.clone())?;
        let billing_provider = BillingProviderRepository::new(ctx.clone());
        let crypto = CryptoRepository::new(ctx.clone());
        let database = DatabaseRepository::new(ctx.clone(), db.clone(), messages.clone());
        let topology = TopologyRepository::new();
        let settings = SettingsRepository::new(ctx.clone(), db.clone());
        let connection = ConnectionRepository::new(ctx.clone(), db.clone());
        let user = UserRepository::new(ctx.clone(), db.clone());
        let repository = RepositoryRepository::new(ctx.clone(), db.clone());
        let repository_schedule = RepositoryScheduleRepository::new(ctx.clone(), db.clone());
        let session = SessionRepository::new(ctx.clone(), db.clone());
        let email_suppression = EmailSuppressionRepository::new(db.clone());
        let billing_account = BillingAccountRepository::new(ctx.clone(), db.clone());
        let billing_customer = BillingCustomerRepository::new(ctx.clone(), db.clone());
        let billing_subscription = BillingSubscriptionRepository::new(ctx.clone(), db.clone());

        let billing_service = BillingService::new(
            ctx.clone(),
            billing_account.clone(),
            billing_customer.clone(),
            billing_subscription.clone(),
            BillingUsageRepository::new(db.clone()),
            billing_provider.clone(),
            user.clone(),
            BillingEntitlementRepository::new(ctx.clone(), db.clone()),
            StorageCreditRepository::new(ctx.clone(), db.clone()),
            messages.clone(),
        );
        let billing_subscription_service = BillingSubscriptionService::new(
            ctx.clone(),
            billing_service.clone(),
            billing_customer.clone(),
            billing_subscription.clone(),
            billing_provider.clone(),
            database.clone(),
            user.clone(),
            messages.clone(),
        );
        let billing_checkout_service = BillingCheckoutService::new(
            ctx.clone(),
            billing_service.clone(),
            billing_subscription_service.clone(),
            billing_customer,
            billing_subscription,
            billing_provider,
            user.clone(),
            database.clone(),
            jwt.clone(),
        );
        let backup_notification_service = BackupNotificationService::new(
            ctx.clone(),
            BackupNotificationRepository::new(ctx.clone(), db.clone()),
            connection.clone(),
            email_suppression.clone(),
            email.clone(),
            messages.clone(),
        );
        Ok(Self {
            storage_offer_service: StorageOfferService::new(
                ctx.clone(),
                StorageOfferRepository::new(ctx.clone(), db.clone()),
                billing_account.clone(),
                billing_service.clone(),
                messages.clone(),
            ),
            database_service: DatabaseService::new(database.clone()),
            meta_service: MetaService::new(ctx.clone(), topology.clone(), settings),
            topology_service: TopologyService::new(ctx.clone(), StorageRepository::new(ctx.clone()), topology.clone()),
            metrics_service: MetricsService::new(
                ctx.clone(),
                messages.clone(),
                repository.clone(),
                RepositoryMetricsRepository::new(db.clone()),
                RepositoryMetricsHistoryRepository::new(ctx.clone(), db.clone()),
                repository_schedule.clone(),
                backup_notification_service.clone(),
                metrics,
            ),
            connection_service: ConnectionService::new(connection.clone(), repository.clone()),
            session_service: SessionService::new(session.clone()),
            family_service: FamilyService::new(
                ctx.clone(),
                billing_account,
                billing_checkout_service.clone(),
                database,
                crypto.clone(),
                email,
                messages.clone(),
            ),
            discord_service: DiscordService::new(
                ctx.clone(),
                DiscordRepository::new(ctx.clone(), db.clone()),
                crypto.clone(),
            ),
            testing_group_service: TestingGroupService::new(
                TestingGroupRepository::new(ctx.clone(), db.clone()),
                messages.clone(),
            ),
            announcement_service: AnnouncementService::new(AnnouncementRepository::new(ctx.clone(), db.clone())),
            email_preferences_service: EmailPreferencesService::new(ctx.clone(), email_suppression, messages.clone()),
            oidc_repository: OidcRepository::new(ctx.clone()),
            ticket_repository: TicketRepository::new(ctx.clone(), db.clone()),
            api_token_repository: ApiTokenRepository::new(ctx.clone(), db.clone()),
            support_log_session_repository: SupportLogSessionRepository::new(db),
            logger_repository: logger,
            jwt_repository: jwt,
            topology_repository: topology,
            connection_repository: connection,
            crypto_repository: crypto,
            user_repository: user,
            repository_repository: repository,
            repository_schedule_repository: repository_schedule,
            session_repository: session,
            api_token_cache_repository: api_token_cache,
            backup_notification_service,
            billing_service,
            billing_checkout_service,
            billing_subscription_service,
        })
    }

    async fn on_module_init(&self) -> Result<()> {
        self.oidc_repository.on_module_init().await?;
        self.topology_service.on_module_init().await
    }

    async fn on_application_bootstrap(&self) -> Result<()> {
        self.database_service.on_application_bootstrap().await
    }

    fn controllers() -> Vec<MappedController<Self>> {
        vec![map::<MetaController>(), map::<SessionController>()]
    }

    async fn authorize(scope: &Scope<Self>, access: &Access, request: &mut Request) -> Result<()> {
        AuthGuard::new(scope.auth_service()).can_activate(access, request).await?;
        if access.internal {
            InternalGuard::new(scope.ctx.clone()).can_activate(request)?;
        }
        Ok(())
    }
}
