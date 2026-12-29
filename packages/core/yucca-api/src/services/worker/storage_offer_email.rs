use component::{Callback, CronJob, Ctx, Result, component};
use js_compat::JsDate;

use crate::enums::DatabaseLock;
use crate::repositories::database::DatabaseRepository;
use crate::repositories::storage_offer::{DueStorageOfferEmail, StorageOfferEmailRecipient, StorageOfferRepository};
use crate::services::storage_grant_email::{
    GrantedEntitlement, StorageGrantEmailService, StorageGrantEmailStatus, StorageGrantRecipient,
};

const RETRY_MINUTES: [(f64, i64); 4] = [(0.0, 1), (1.0, 5), (2.0, 15), (3.0, 60)];

fn retry_minutes(attempts: f64) -> Option<i64> {
    RETRY_MINUTES.iter().find(|(count, _)| *count == attempts).map(|(_, minutes)| *minutes)
}

#[component]
pub struct StorageOfferEmailService {
    ctx: Ctx,
    database: DatabaseRepository,
    offers: StorageOfferRepository,
    notifications: StorageGrantEmailService,
}

#[component]
impl StorageOfferEmailService {
    pub fn new(
        ctx: Ctx,
        database: DatabaseRepository,
        offers: StorageOfferRepository,
        notifications: StorageGrantEmailService,
    ) -> Self {
        Self { ctx, database, offers, notifications }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![CronJob::new(CronJob::EVERY_30_SECONDS, self, |service| async move { service.send_due().await })]
    }

    pub async fn send_due(&self) -> Result<()> {
        let service = self.clone();
        let send = Callback::new(move |()| {
            let service = service.clone();
            async move { service.send_all_due().await }
        });
        self.database.try_with_lock(DatabaseLock::StorageOfferEmails, send).await
    }

    async fn send_all_due(&self) -> Result<()> {
        for DueStorageOfferEmail { id, email_attempts } in self.offers.due_emails(self.ctx.now()).await? {
            let recipient = self.offers.email_recipient(&id, self.ctx.now()).await?;
            let next_attempt = match recipient {
                Some(recipient) => self.send(recipient, email_attempts).await?,
                None => None,
            };
            self.offers.record_email_attempt(&id, next_attempt).await?;
        }
        Ok(())
    }

    async fn send(&self, recipient: StorageOfferEmailRecipient, attempts: f64) -> Result<Option<JsDate>> {
        let StorageOfferEmailRecipient {
            user_id,
            email,
            disabled,
            email_template,
            id,
            free_gigabytes,
            requires_subscription,
            keep_minimum,
            ends_at,
        } = recipient;
        let user = StorageGrantRecipient { id: user_id, email, disabled };
        let grant = GrantedEntitlement { id, free_gigabytes, requires_subscription, keep_minimum, ends_at };
        let status = self.notifications.send(user, grant, email_template.as_deref()).await?;
        let delay = retry_minutes(attempts).filter(|_| status == Some(StorageGrantEmailStatus::Failed));
        Ok(delay.map(|minutes| JsDate(self.ctx.now().millis() + minutes * 60_000)))
    }
}
