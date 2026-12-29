use backups_shared::logger::LoggerRepository;
use component::{Callback, CronJob, Ctx, Error, Result, component};
use indexmap::{IndexMap, IndexSet};
use js_compat::JsDate;

use crate::enums::DatabaseLock;
use crate::env::WorkerEnv;
use crate::repositories::database::DatabaseRepository;
use crate::repositories::repository::{RepositoryRepository, RepositoryStorage};
use crate::repositories::rgw::RgwRepository;
use crate::repositories::rgw_fleet::RgwFleetRepository;
use crate::repositories::user::{UserId, UserRepository};
use crate::utils::js::date;

#[component]
pub struct AccountDeletionService {
    ctx: Ctx,
    logger: LoggerRepository,
    database: DatabaseRepository,
    users: UserRepository,
    repositories: RepositoryRepository,
    fleet: RgwFleetRepository,
}

#[component]
impl AccountDeletionService {
    pub fn new(
        ctx: Ctx,
        logger: LoggerRepository,
        database: DatabaseRepository,
        users: UserRepository,
        repositories: RepositoryRepository,
        fleet: RgwFleetRepository,
    ) -> Self {
        Self { ctx, logger, database, users, repositories, fleet }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![CronJob::new(CronJob::EVERY_10_MINUTES, self, |service| async move { service.run().await })]
    }

    pub async fn run(&self) -> Result<()> {
        let service = self.clone();
        let delete = Callback::new(move |()| {
            let service = service.clone();
            async move { service.delete_due(service.ctx.now()).await }
        });
        self.database.try_with_lock(DatabaseLock::AccountDeletion, delete).await
    }

    pub async fn delete_due(&self, now: JsDate) -> Result<()> {
        let requested_before = date(now.millis() as f64 - WorkerEnv::new(&self.ctx).account_deletion_delay_ms())?;
        for UserId { id } in self.users.get_due_for_deletion(requested_before).await? {
            match self.delete_account(&id).await {
                Ok(()) => self.logger.info(&format!("Deleted account {id} and its data")),
                Err(error) => {
                    self.logger.error_cause(&error, &format!("Failed to delete account {id}; retrying on the next run"))
                }
            }
        }
        Ok(())
    }

    async fn delete_account(&self, user_id: &str) -> Result<()> {
        let repositories = self.repositories.get_storage_by_user(user_id).await?;
        let clusters = self.fleet.clusters()?.into_iter().map(|cluster| (cluster.cluster_code, cluster.rgw));
        let clusters: IndexMap<String, RgwRepository> = clusters.collect();

        for RepositoryStorage { id, storage_cluster_code } in &repositories {
            let missing = || {
                Error::plain(format!(
                    "No RGW admin endpoint for cluster '{storage_cluster_code}' holding repository {id}"
                ))
            };
            clusters.get(storage_cluster_code).ok_or_else(missing)?.purge_bucket(id).await?;
        }

        let purged: IndexSet<String> = repositories.into_iter().map(|repository| repository.id).collect();
        self.users.delete_account(user_id, &purged.into_iter().collect::<Vec<_>>()).await
    }
}
