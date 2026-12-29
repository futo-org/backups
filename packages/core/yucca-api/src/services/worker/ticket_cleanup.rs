use component::{CronJob, Result, component};

use crate::repositories::ticket::TicketRepository;

#[component]
pub struct TicketCleanupService {
    tickets: TicketRepository,
}

#[component]
impl TicketCleanupService {
    pub fn new(tickets: TicketRepository) -> Self {
        Self { tickets }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![CronJob::new(CronJob::EVERY_HOUR, self, |service| async move { service.delete_expired().await })]
    }

    pub async fn delete_expired(&self) -> Result<()> {
        self.tickets.delete_expired().await
    }
}
