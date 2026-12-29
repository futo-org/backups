use backups_shared::email::EmailRepository;
use backups_shared::logger::LoggerRepository as MessageLogger;
use component::{AbortSignal, CronJob, CronReporter, Ctx, Result};
use db::{Db, Postgres};
use futures::try_join;
use std::sync::Arc;
use telemetry::{LoggerRepository, MetricService};

use crate::repositories::beta_invites::BetaInvitesRepository;
use crate::repositories::billing_account::BillingAccountRepository;
use crate::repositories::billing_customer::BillingCustomerRepository;
use crate::repositories::billing_entitlement::BillingEntitlementRepository;
use crate::repositories::billing_metrics::BillingMetricsRepository;
use crate::repositories::billing_notice::BillingNoticeRepository;
use crate::repositories::billing_provider::BillingProviderRepository;
use crate::repositories::billing_subscription::BillingSubscriptionRepository;
use crate::repositories::billing_usage::BillingUsageRepository;
use crate::repositories::connection_metrics::ConnectionMetricsRepository;
use crate::repositories::database::DatabaseRepository;
use crate::repositories::email_audience::EmailAudienceRepository;
use crate::repositories::email_campaign::EmailCampaignRepository;
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::repositories::invite_code::InviteCodeRepository;
use crate::repositories::meter::MeterRepository;
use crate::repositories::repository::RepositoryRepository;
use crate::repositories::repository_schedule::RepositoryScheduleRepository;
use crate::repositories::rgw_fleet::RgwFleetRepository;
use crate::repositories::storage::StorageRepository;
use crate::repositories::storage_credit::StorageCreditRepository;
use crate::repositories::storage_offer::StorageOfferRepository;
use crate::repositories::testing_group::TestingGroupRepository;
use crate::repositories::ticket::TicketRepository;
use crate::repositories::topology::TopologyRepository;
use crate::repositories::user::UserRepository;
use crate::repositories::user_allowlist::UserAllowlistRepository;
use crate::services::billing::BillingService;
use crate::services::billing_subscription::BillingSubscriptionService;
use crate::services::billing_usage::BillingUsageService;
use crate::services::database::DatabaseService;
use crate::services::email::EmailService;
use crate::services::storage_grant_email::StorageGrantEmailService;
use crate::services::topology::TopologyService;
use crate::services::worker::account_deletion::AccountDeletionService;
use crate::services::worker::backup_overdue::BackupOverdueService;
use crate::services::worker::beta_invites::BetaInvitesService;
use crate::services::worker::billing_metrics::BillingMetricsService;
use crate::services::worker::billing_notice::BillingNoticeService;
use crate::services::worker::billing_usage_job::BillingUsageJobService;
use crate::services::worker::email_scheduler::EmailSchedulerService;
use crate::services::worker::invite_metrics::InviteMetricsService;
use crate::services::worker::metrics::MetricsService;
use crate::services::worker::storage_offer_email::StorageOfferEmailService;
use crate::services::worker::ticket_cleanup::TicketCleanupService;
use crate::utils::database::postgres_options;

pub struct WorkerProviders {
    beta_invites_service: BetaInvitesService,
    metrics_service: MetricsService,
    invite_metrics_service: InviteMetricsService,
    topology_service: TopologyService,
    database_service: DatabaseService,
    billing_usage_job_service: BillingUsageJobService,
    billing_metrics_service: BillingMetricsService,
    billing_notice_service: BillingNoticeService,
    email_scheduler_service: EmailSchedulerService,
    storage_offer_email_service: StorageOfferEmailService,
    ticket_cleanup_service: TicketCleanupService,
    backup_overdue_service: BackupOverdueService,
    account_deletion_service: AccountDeletionService,
}

impl WorkerProviders {
    pub const MODULE: &'static str = "WorkerModule";
    pub const IMPORTS: &'static [&'static str] = &["KyselyModule", "DiscoveryModule", "ScheduleModule"];

    pub fn new(ctx: &Ctx) -> Result<Self> {
        let db = Db::new(Postgres::new(postgres_options(ctx)));
        let logger = MessageLogger::new(ctx.clone());
        let metrics = MetricService::new(ctx.clone());
        let email = EmailRepository::new(ctx.clone())?;
        let topology = TopologyRepository::new();
        let fleet = RgwFleetRepository::new(ctx.clone(), topology.clone());
        let database = DatabaseRepository::new(ctx.clone(), db.clone(), logger.clone());
        let user = UserRepository::new(ctx.clone(), db.clone());
        let repository = RepositoryRepository::new(ctx.clone(), db.clone());
        let billing_provider = BillingProviderRepository::new(ctx.clone());
        let billing_account = BillingAccountRepository::new(ctx.clone(), db.clone());
        let billing_customer = BillingCustomerRepository::new(ctx.clone(), db.clone());
        let billing_subscription = BillingSubscriptionRepository::new(ctx.clone(), db.clone());
        let billing_entitlement = BillingEntitlementRepository::new(ctx.clone(), db.clone());
        let storage_credit = StorageCreditRepository::new(ctx.clone(), db.clone());
        let billing_usage = BillingUsageRepository::new(db.clone());
        let email_audience = EmailAudienceRepository::new(db.clone());
        let email_suppression = EmailSuppressionRepository::new(db.clone());

        let billing_service = BillingService::new(
            ctx.clone(),
            billing_account.clone(),
            billing_customer.clone(),
            billing_subscription.clone(),
            billing_usage.clone(),
            billing_provider.clone(),
            user.clone(),
            billing_entitlement.clone(),
            storage_credit.clone(),
            logger.clone(),
        );
        let billing_subscription_service = BillingSubscriptionService::new(
            ctx.clone(),
            billing_service.clone(),
            billing_customer.clone(),
            billing_subscription.clone(),
            billing_provider.clone(),
            database.clone(),
            user.clone(),
            logger.clone(),
        );
        let billing_usage_service = BillingUsageService::new(
            ctx.clone(),
            billing_service.clone(),
            billing_subscription_service,
            billing_subscription.clone(),
            billing_usage,
            billing_provider.clone(),
            billing_entitlement.clone(),
            storage_credit.clone(),
            email_audience.clone(),
            logger.clone(),
        );
        let storage_grant_email_service = StorageGrantEmailService::new(
            ctx.clone(),
            billing_service.clone(),
            user.clone(),
            TestingGroupRepository::new(ctx.clone(), db.clone()),
            email.clone(),
            email_suppression.clone(),
            logger.clone(),
        );
        let email_service = EmailService::new(
            ctx.clone(),
            EmailCampaignRepository::new(ctx.clone(), db.clone()),
            email_audience.clone(),
            email_suppression.clone(),
            email.clone(),
            LoggerRepository::new(ctx.clone()),
        );
        Ok(Self {
            beta_invites_service: BetaInvitesService::new(
                logger.clone(),
                BetaInvitesRepository::new(db.clone()),
                metrics.clone(),
            ),
            metrics_service: MetricsService::new(
                ctx.clone(),
                logger.clone(),
                fleet.clone(),
                MeterRepository::new(ctx.clone(), db.clone()),
                repository.clone(),
                ConnectionMetricsRepository::new(ctx.clone(), db.clone()),
                metrics.clone(),
            ),
            invite_metrics_service: InviteMetricsService::new(
                ctx.clone(),
                logger.clone(),
                UserAllowlistRepository::new(db.clone()),
                InviteCodeRepository::new(ctx.clone(), db.clone()),
                metrics.clone(),
            ),
            topology_service: TopologyService::new(ctx.clone(), StorageRepository::new(ctx.clone()), topology),
            database_service: DatabaseService::new(database.clone()),
            billing_usage_job_service: BillingUsageJobService::new(
                ctx.clone(),
                billing_usage_service,
                billing_provider.clone(),
                database.clone(),
                billing_customer,
            ),
            billing_metrics_service: BillingMetricsService::new(
                ctx.clone(),
                logger.clone(),
                billing_subscription.clone(),
                billing_entitlement,
                billing_provider.clone(),
                BillingMetricsRepository::new(db.clone()),
                billing_service.clone(),
                metrics,
            ),
            billing_notice_service: BillingNoticeService::new(
                ctx.clone(),
                storage_credit,
                BillingNoticeRepository::new(db.clone()),
                email_audience,
                billing_account,
                billing_service,
                billing_subscription,
                billing_provider,
                email_suppression.clone(),
                database.clone(),
                email.clone(),
                logger.clone(),
            ),
            email_scheduler_service: EmailSchedulerService::new(email_service),
            storage_offer_email_service: StorageOfferEmailService::new(
                ctx.clone(),
                database.clone(),
                StorageOfferRepository::new(ctx.clone(), db.clone()),
                storage_grant_email_service,
            ),
            ticket_cleanup_service: TicketCleanupService::new(TicketRepository::new(ctx.clone(), db.clone())),
            backup_overdue_service: BackupOverdueService::new(
                ctx.clone(),
                RepositoryScheduleRepository::new(ctx.clone(), db),
                email_suppression,
                database.clone(),
                email,
                logger.clone(),
            ),
            account_deletion_service: AccountDeletionService::new(
                ctx.clone(),
                logger,
                database,
                user,
                repository,
                fleet,
            ),
        })
    }

    pub async fn on_module_init(&self) -> Result<()> {
        self.topology_service.on_module_init().await
    }

    /// The timers start in the order of the module, before the application is up.
    pub fn start_cron_jobs(&self, ctx: &Ctx, reporter: &Arc<dyn CronReporter>) -> Result<()> {
        let jobs = [
            self.beta_invites_service.cron_jobs(),
            self.metrics_service.cron_jobs(),
            self.invite_metrics_service.cron_jobs(),
            self.billing_usage_job_service.cron_jobs(),
            self.billing_metrics_service.cron_jobs(),
            self.billing_notice_service.cron_jobs(),
            self.email_scheduler_service.cron_jobs(),
            self.storage_offer_email_service.cron_jobs(),
            self.ticket_cleanup_service.cron_jobs(),
            self.backup_overdue_service.cron_jobs(),
            self.account_deletion_service.cron_jobs(),
        ];
        let start = |job: CronJob| job.start(ctx, reporter.clone(), AbortSignal::new());
        jobs.into_iter().flatten().try_for_each(start)
    }

    /// Billing metrics depend on what the others are made of, so Nest starts them after the others are done.
    pub async fn on_application_bootstrap(&self) -> Result<()> {
        try_join!(
            self.beta_invites_service.on_application_bootstrap(),
            self.metrics_service.on_application_bootstrap(),
            self.invite_metrics_service.on_application_bootstrap(),
            self.database_service.on_application_bootstrap(),
        )?;
        self.billing_metrics_service.on_application_bootstrap().await
    }
}
