use backups_shared::logger::LoggerRepository;
use component::{CronJob, Result, component};
use telemetry::{Gauge, MetricOptions, MetricService};

use crate::repositories::beta_invites::BetaInvitesRepository;

#[component]
pub struct BetaInvitesService {
    logger: LoggerRepository,
    invites: BetaInvitesRepository,
    backed_up_accounts: Gauge,
}

#[component]
impl BetaInvitesService {
    pub fn new(logger: LoggerRepository, invites: BetaInvitesRepository, metric_service: MetricService) -> Self {
        let description = "Non-FUTO accounts with at least one completed backup, assumed invited during beta";
        let options = MetricOptions { description: Some(description.into()) };
        let backed_up_accounts = metric_service.get_gauge("beta_invites_backed_up_accounts", Some(options));
        Self { logger, invites, backed_up_accounts }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![CronJob::new(CronJob::EVERY_5_MINUTES, self, |service| async move { service.sync().await })]
    }

    pub async fn on_application_bootstrap(&self) -> Result<()> {
        self.sync().await
    }

    pub async fn sync(&self) -> Result<()> {
        match self.invites.get_backed_up_account_count().await {
            Ok(count) => self.backed_up_accounts.record(count, None),
            Err(error) => self.logger.error_cause(&error, "Failed to sync beta invite backup count"),
        }
        Ok(())
    }
}
