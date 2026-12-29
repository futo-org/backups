use std::sync::{Arc, Mutex, PoisonError};

use backups_shared::logger::LoggerRepository;
use component::{Callback, Ctx, Error, Result, component};
use db::{Db, Lock, MigrationReport, MigrationStatus, Migrator, Postgres, migrations};
use js_compat::JsValue;

use crate::enums::DatabaseLock;
use crate::env::{Env, NodeEnv};
use crate::utils::database::postgres_options;

const MIGRATION_TABLE: &str = "kysely_migrations";
const MIGRATION_LOCK_TABLE: &str = "kysely_migrations_lock";

#[component]
pub struct DatabaseRepository {
    ctx: Ctx,
    db: Db,
    logger: LoggerRepository,
    locks: Db,
}

#[component]
impl DatabaseRepository {
    pub fn new(ctx: Ctx, db: Db, logger: LoggerRepository) -> Self {
        let locks = Db::new(Postgres::new(postgres_options(&ctx)));
        Self { ctx, db, logger, locks }
    }

    pub async fn shutdown(&self) -> Result<()> {
        self.db.close().await?;
        self.locks.close().await
    }

    pub async fn with_lock(&self, lock: DatabaseLock, callback: Callback<(), JsValue>) -> Result<JsValue> {
        self.locks.with_lock(Lock::Id(lock.id()), || callback.call(())).await
    }

    #[js(name = "withLock")]
    pub async fn with_keyed_lock(
        &self,
        lock: DatabaseLock,
        key: &str,
        callback: Callback<(), JsValue>,
    ) -> Result<JsValue> {
        self.locks.with_lock(Lock::Keyed(lock.id(), key), || callback.call(())).await
    }

    #[js(skip)]
    pub async fn with_key<T, F>(
        &self,
        lock: DatabaseLock,
        key: &str,
        operation: impl Fn() -> F + Send + Sync + 'static,
    ) -> Result<T>
    where
        T: Send + 'static,
        F: Future<Output = Result<T>> + Send + 'static,
    {
        let result = Arc::new(Mutex::new(None));
        let slot = result.clone();
        let callback = Callback::new(move |()| {
            let (slot, running) = (slot.clone(), operation());
            async move {
                *slot.lock().unwrap_or_else(PoisonError::into_inner) = Some(running.await?);
                Ok(JsValue::Undefined)
            }
        });
        self.with_keyed_lock(lock, key, callback).await?;
        let result = result.lock().unwrap_or_else(PoisonError::into_inner).take();
        result.ok_or_else(|| Error::type_error("the lock was released before its operation ran"))
    }

    pub async fn try_with_lock(&self, lock: DatabaseLock, callback: Callback<(), ()>) -> Result<()> {
        self.locks.try_with_lock(Lock::Id(lock.id()), || callback.call(())).await.map(|_| ())
    }

    pub async fn run_migrations(&self) -> Result<()> {
        self.logger.debug("Running migrations");

        let is_development = Env::new(&self.ctx).node_env() == NodeEnv::Development;
        let MigrationReport { error, results } = self.migrator(is_development).migrate_to_latest().await;

        for result in results.unwrap_or_default() {
            match result.status {
                MigrationStatus::Success => self.logger.debug(&format!("Migration \"{}\" succeeded", result.name)),
                MigrationStatus::Error => self.logger.error(&format!("Migration \"{}\" failed", result.name)),
                MigrationStatus::NotExecuted => {}
            }
        }

        if let Some(error) = error {
            self.logger.error(&format!("Migrations failed: {error}"));
            if !is_development {
                return Err(error);
            }
            self.logger.warn("⚠️ Ignoring error in development mode!");
        }

        self.logger.info("Finished running migrations");
        Ok(())
    }

    fn migrator(&self, allow_unordered: bool) -> Migrator {
        Migrator {
            db: self.db.clone(),
            migrations: migrations::YUCCA_API,
            table: MIGRATION_TABLE,
            lock_table: MIGRATION_LOCK_TABLE,
            allow_unordered,
            clock: self.ctx.clock.clone(),
            env: self.ctx.env.clone(),
        }
    }
}
