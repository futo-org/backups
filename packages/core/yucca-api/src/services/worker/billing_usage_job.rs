use component::{Callback, CronJob, Ctx, Result, component};

use crate::enums::DatabaseLock;
use crate::repositories::billing_customer::BillingCustomerRepository;
use crate::repositories::billing_provider::BillingProviderRepository;
use crate::repositories::database::DatabaseRepository;
use crate::services::billing_usage::BillingUsageService;

#[component]
pub struct BillingUsageJobService {
    ctx: Ctx,
    usage: BillingUsageService,
    provider: BillingProviderRepository,
    database: DatabaseRepository,
    customers: BillingCustomerRepository,
}

#[component]
impl BillingUsageJobService {
    pub fn new(
        ctx: Ctx,
        usage: BillingUsageService,
        provider: BillingProviderRepository,
        database: DatabaseRepository,
        customers: BillingCustomerRepository,
    ) -> Self {
        Self { ctx, usage, provider, database, customers }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![
            CronJob::new("0 0 1 * * *", self, |service| async move { service.run_daily_jobs().await }).in_zone("UTC"),
            CronJob::new(CronJob::EVERY_HOUR, self, |service| async move { service.clear_stale_confirmed_ips().await }),
        ]
    }

    pub async fn run_daily_jobs(&self) -> Result<()> {
        if !self.provider.is_enabled() {
            return Ok(());
        }
        let service = self.clone();
        let run = Callback::new(move |()| {
            let service = service.clone();
            async move { service.usage.run_jobs(service.ctx.now()).await }
        });
        self.database.try_with_lock(DatabaseLock::BillingJobs, run).await
    }

    pub async fn clear_stale_confirmed_ips(&self) -> Result<()> {
        self.customers.clear_stale_confirmed_ips().await
    }
}
