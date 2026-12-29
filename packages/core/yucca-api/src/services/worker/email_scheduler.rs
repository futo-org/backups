use component::{CronJob, Result, component};

use crate::services::email::EmailService;

#[component]
pub struct EmailSchedulerService {
    email: EmailService,
}

#[component]
impl EmailSchedulerService {
    pub fn new(email: EmailService) -> Self {
        Self { email }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![CronJob::new(CronJob::EVERY_30_SECONDS, self, |service| async move { service.send_due_campaigns().await })]
    }

    pub async fn send_due_campaigns(&self) -> Result<()> {
        self.email.run_due_campaigns().await
    }
}
