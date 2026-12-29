use async_trait::async_trait;
use backups_shared::email::EmailRepository;
use backups_shared::jwt::{JwtDuration, JwtKeys, JwtRepository};
use backups_shared::logger::LoggerRepository as MessageLogger;
use component::{Ctx, Model, Result};
use db::{Db, Postgres};
use http_server::server::Request;
use telemetry::LoggerRepository;

use super::{Access, MappedController, Providers, Scope, map};
use crate::constants::ADMIN_OPENAPI;
use crate::controllers::admin::session::SessionController;
use crate::env::AdminEnv;
use crate::middleware::admin_auth::AuthGuard;
use crate::repositories::admin_oidc::AdminOidcRepository;
use crate::repositories::announcement::AnnouncementRepository;
use crate::repositories::billing::BillingRepository;
use crate::repositories::billing_account::BillingAccountRepository;
use crate::repositories::billing_customer::BillingCustomerRepository;
use crate::repositories::billing_dashboard::BillingDashboardRepository;
use crate::repositories::billing_entitlement::BillingEntitlementRepository;
use crate::repositories::billing_provider::BillingProviderRepository;
use crate::repositories::billing_subscription::BillingSubscriptionRepository;
use crate::repositories::billing_usage::BillingUsageRepository;
use crate::repositories::clerk::ClerkRepository;
use crate::repositories::columbo::ColumboRepository;
use crate::repositories::connection::ConnectionRepository;
use crate::repositories::database::DatabaseRepository;
use crate::repositories::discord_invite::DiscordInviteRepository;
use crate::repositories::discord_link::DiscordLinkRepository;
use crate::repositories::email_audience::EmailAudienceRepository;
use crate::repositories::email_campaign::EmailCampaignRepository;
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::repositories::feature_flag::FeatureFlagRepository;
use crate::repositories::futo_backups_bot::FutoBackupsBotRepository;
use crate::repositories::invite_code::InviteCodeRepository;
use crate::repositories::repository::RepositoryRepository;
use crate::repositories::restic_jwt::ResticJwtRepository;
use crate::repositories::session::SessionRepository;
use crate::repositories::settings::SettingsRepository;
use crate::repositories::storage::StorageRepository;
use crate::repositories::storage_credit::StorageCreditRepository;
use crate::repositories::storage_offer::StorageOfferRepository;
use crate::repositories::support_log_session::SupportLogSessionRepository;
use crate::repositories::testing_group::TestingGroupRepository;
use crate::repositories::topology::TopologyRepository;
use crate::repositories::user::UserRepository;
use crate::repositories::user_allowlist::UserAllowlistRepository;
use crate::services::admin::allowlist::AllowlistService;
use crate::services::admin::announcement::AnnouncementService;
use crate::services::admin::auth::AuthService;
use crate::services::admin::billing_admin::BillingAdminService;
use crate::services::admin::billing_dashboard::BillingDashboardService;
use crate::services::admin::billing_entitlement::BillingEntitlementService;
use crate::services::admin::columbo::ColumboService;
use crate::services::admin::discord_invite::DiscordInviteService;
use crate::services::admin::features::FeaturesService;
use crate::services::admin::invite_code::InviteCodeService;
use crate::services::admin::repository::RepositoryService;
use crate::services::admin::session::SessionService;
use crate::services::admin::settings::SettingsService;
use crate::services::admin::stats::StatsService;
use crate::services::admin::testing_group::TestingGroupService;
use crate::services::admin::user::UserService;
use crate::services::billing::BillingService;
use crate::services::billing_subscription::BillingSubscriptionService;
use crate::services::database::DatabaseService;
use crate::services::email::EmailService;
use crate::services::storage_grant_email::StorageGrantEmailService;
use crate::services::storage_offer::StorageOfferService;
use crate::services::topology::TopologyService;
use crate::utils::database::postgres_options;
use crate::utils::openapi::OpenApiOptions;

/// Each field has the name of its class: the test bridge takes them from the container of a Nest application.
#[derive(Clone, Debug, Model)]
#[model(bridge)]
pub struct AdminProviders {
    pub logger_repository: LoggerRepository,
    pub email_repository: EmailRepository,
    pub jwt_repository: JwtRepository,
    pub admin_oidc_repository: AdminOidcRepository,
    pub billing_repository: BillingRepository,
    pub connection_repository: ConnectionRepository,
    pub email_suppression_repository: EmailSuppressionRepository,
    pub feature_flag_repository: FeatureFlagRepository,
    pub support_log_session_repository: SupportLogSessionRepository,
    pub testing_group_repository: TestingGroupRepository,
    pub database_service: DatabaseService,
    pub storage_offer_service: StorageOfferService,
    pub allowlist_service: AllowlistService,
    pub columbo_service: ColumboService,
    pub discord_invite_service: DiscordInviteService,
    pub invite_code_service: InviteCodeService,
    pub user_service: UserService,
    pub session_service: SessionService,
    pub settings_service: SettingsService,
    pub topology_service: TopologyService,
    pub repository_service: RepositoryService,
    pub announcement_service: AnnouncementService,
    pub email_service: EmailService,
    pub stats_service: StatsService,
    pub billing_admin_service: BillingAdminService,
    pub billing_entitlement_service: BillingEntitlementService,
    pub billing_dashboard_service: BillingDashboardService,
}

fn session_keys(env: &AdminEnv<'_>) -> JwtKeys {
    JwtKeys {
        es256_private_key: env.jwt_private_key(),
        hybrid_private_key: env.jwt_hybrid_private_key(),
        expires_in: JwtDuration::Text(env.jwt_expires_in()),
    }
}

fn restic_keys(env: &AdminEnv<'_>) -> JwtKeys {
    JwtKeys {
        es256_private_key: env.restic_jwt_private_key(),
        hybrid_private_key: env.restic_jwt_hybrid_private_key(),
        expires_in: JwtDuration::Text(env.restic_jwt_expires_in()),
    }
}

/// The services that Nest makes for every request, because they write to its wide context.
impl Scope<AdminProviders> {
    pub fn auth_service(&self) -> AuthService {
        AuthService::new(
            self.ctx.clone(),
            self.providers.admin_oidc_repository.clone(),
            self.providers.jwt_repository.clone(),
            self.wide_context.clone(),
        )
    }

    pub fn features_service(&self) -> FeaturesService {
        FeaturesService::new(
            self.providers.logger_repository.clone(),
            self.wide_context.clone(),
            self.providers.feature_flag_repository.clone(),
            self.providers.testing_group_repository.clone(),
        )
    }

    pub fn testing_group_service(&self) -> TestingGroupService {
        TestingGroupService::new(
            self.ctx.clone(),
            self.providers.testing_group_repository.clone(),
            self.providers.email_suppression_repository.clone(),
            self.providers.email_repository.clone(),
            self.providers.logger_repository.clone(),
            self.wide_context.clone(),
        )
    }
}

#[async_trait]
impl Providers for AdminProviders {
    const MODULE: &'static str = "AdminModule";
    const IMPORTS: &'static [&'static str] = &["KyselyModule"];
    const OPENAPI: OpenApiOptions = ADMIN_OPENAPI;

    fn new(ctx: &Ctx) -> Result<Self> {
        let env = AdminEnv::new(ctx);
        let db = Db::new(Postgres::new(postgres_options(ctx)));
        let logger = LoggerRepository::new(ctx.clone());
        let messages = MessageLogger::new(ctx.clone());
        let email = EmailRepository::new(ctx.clone())?;
        let jwt = JwtRepository::new(ctx.clone(), session_keys(&env))?;
        let restic_jwt = ResticJwtRepository::new(ctx.clone(), restic_keys(&env))?;
        let clerk = ClerkRepository::new(ctx.clone(), env.clerk_secret_key(), None);
        let billing_provider = BillingProviderRepository::new(ctx.clone());
        let database = DatabaseRepository::new(ctx.clone(), db.clone(), messages.clone());
        let topology = TopologyRepository::new();
        let user = UserRepository::new(ctx.clone(), db.clone());
        let session = SessionRepository::new(ctx.clone(), db.clone());
        let repository = RepositoryRepository::new(ctx.clone(), db.clone());
        let connection = ConnectionRepository::new(ctx.clone(), db.clone());
        let testing_group = TestingGroupRepository::new(ctx.clone(), db.clone());
        let email_suppression = EmailSuppressionRepository::new(db.clone());
        let billing_account = BillingAccountRepository::new(ctx.clone(), db.clone());
        let billing_customer = BillingCustomerRepository::new(ctx.clone(), db.clone());
        let billing_subscription = BillingSubscriptionRepository::new(ctx.clone(), db.clone());
        let billing_entitlement = BillingEntitlementRepository::new(ctx.clone(), db.clone());
        let storage_credit = StorageCreditRepository::new(ctx.clone(), db.clone());

        let billing_service = BillingService::new(
            ctx.clone(),
            billing_account.clone(),
            billing_customer.clone(),
            billing_subscription.clone(),
            BillingUsageRepository::new(db.clone()),
            billing_provider.clone(),
            user.clone(),
            billing_entitlement.clone(),
            storage_credit.clone(),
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
        let billing_admin_service = BillingAdminService::new(
            ctx.clone(),
            billing_service.clone(),
            billing_customer,
            billing_subscription,
            billing_provider.clone(),
            billing_subscription_service,
        );
        let storage_grant_email_service = StorageGrantEmailService::new(
            ctx.clone(),
            billing_service.clone(),
            user.clone(),
            testing_group.clone(),
            email.clone(),
            email_suppression.clone(),
            messages.clone(),
        );
        Ok(Self {
            admin_oidc_repository: AdminOidcRepository::new(ctx.clone()),
            billing_repository: BillingRepository::new(db.clone()),
            feature_flag_repository: FeatureFlagRepository::new(ctx.clone(), db.clone()),
            support_log_session_repository: SupportLogSessionRepository::new(db.clone()),
            database_service: DatabaseService::new(database),
            storage_offer_service: StorageOfferService::new(
                ctx.clone(),
                StorageOfferRepository::new(ctx.clone(), db.clone()),
                billing_account.clone(),
                billing_service.clone(),
                messages.clone(),
            ),
            allowlist_service: AllowlistService::new(
                ctx.clone(),
                UserAllowlistRepository::new(db.clone()),
                email.clone(),
                logger.clone(),
            ),
            columbo_service: ColumboService::new(ColumboRepository::new(ctx.clone()), user.clone()),
            discord_invite_service: DiscordInviteService::new(
                DiscordInviteRepository::new(ctx.clone(), db.clone()),
                FutoBackupsBotRepository::new(ctx.clone()),
                logger.clone(),
            ),
            invite_code_service: InviteCodeService::new(
                ctx.clone(),
                InviteCodeRepository::new(ctx.clone(), db.clone()),
            ),
            user_service: UserService::new(
                ctx.clone(),
                user.clone(),
                session.clone(),
                DiscordLinkRepository::new(ctx.clone(), db.clone()),
                billing_account,
                billing_admin_service.clone(),
                clerk,
            ),
            session_service: SessionService::new(session),
            settings_service: SettingsService::new(SettingsRepository::new(ctx.clone(), db.clone()), topology.clone()),
            topology_service: TopologyService::new(ctx.clone(), StorageRepository::new(ctx.clone()), topology.clone()),
            repository_service: RepositoryService::new(
                repository.clone(),
                user.clone(),
                connection.clone(),
                restic_jwt,
                topology,
            ),
            announcement_service: AnnouncementService::new(
                ctx.clone(),
                AnnouncementRepository::new(ctx.clone(), db.clone()),
                testing_group.clone(),
                logger.clone(),
            ),
            email_service: EmailService::new(
                ctx.clone(),
                EmailCampaignRepository::new(ctx.clone(), db.clone()),
                EmailAudienceRepository::new(db.clone()),
                email_suppression.clone(),
                email.clone(),
                logger.clone(),
            ),
            stats_service: StatsService::new(ctx.clone(), user.clone(), repository),
            billing_entitlement_service: BillingEntitlementService::new(
                ctx.clone(),
                billing_service.clone(),
                storage_grant_email_service,
                billing_entitlement,
                storage_credit,
                user,
                logger.clone(),
            ),
            billing_dashboard_service: BillingDashboardService::new(
                ctx.clone(),
                BillingDashboardRepository::new(db),
                billing_service,
                billing_provider,
            ),
            logger_repository: logger,
            email_repository: email,
            jwt_repository: jwt,
            connection_repository: connection,
            email_suppression_repository: email_suppression,
            testing_group_repository: testing_group,
            billing_admin_service,
        })
    }

    async fn on_module_init(&self) -> Result<()> {
        self.admin_oidc_repository.on_module_init().await?;
        self.topology_service.on_module_init().await
    }

    async fn on_application_bootstrap(&self) -> Result<()> {
        self.database_service.on_application_bootstrap().await
    }

    fn controllers() -> Vec<MappedController<Self>> {
        vec![map::<SessionController>()]
    }

    async fn authorize(scope: &Scope<Self>, access: &Access, request: &mut Request) -> Result<()> {
        AuthGuard::new(scope.auth_service()).can_activate(access, request).await
    }
}
