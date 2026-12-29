use std::sync::Arc;

use async_trait::async_trait;
use component::{Error, ForeignRef, Result};
use tokio::sync::RwLock;

use crate::{Connection, Database, Rows, Sql, SqlParam, Transaction};

const DEADLOCK_DETECTED: &str = "40P01";
const MAX_TRANSACTION_ATTEMPTS: u32 = 3;

#[derive(Clone)]
pub struct Db(Arc<dyn Database>);

component::foreign_type!(Db);

impl Db {
    pub fn new(database: impl Database + 'static) -> Self {
        Self(Arc::new(database))
    }

    pub async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows> {
        self.0.query(sql, params).await
    }

    pub async fn run(&self, sql: &Sql) -> Result<Rows> {
        self.0.query(sql.text(), sql.params()).await
    }

    pub fn is_transaction(&self) -> bool {
        self.0.is_transaction()
    }

    pub fn origin(&self) -> Option<ForeignRef> {
        self.0.origin()
    }

    pub async fn close(&self) -> Result<()> {
        self.0.close().await
    }

    pub(crate) fn connection(&self) -> &dyn Connection {
        &*self.0
    }

    pub async fn dedicated(&self) -> Result<Box<dyn Connection>> {
        self.0.dedicated().await
    }

    pub async fn begin(&self) -> Result<OpenTransaction> {
        let shared = Arc::new(Shared(RwLock::new(State::Open(self.0.begin().await?))));
        Ok(OpenTransaction { db: Db(shared.clone()), shared })
    }

    pub async fn transaction<T, F: Future<Output = Result<T>>>(&self, operation: impl FnOnce(Db) -> F) -> Result<T> {
        let transaction = self.begin().await?;
        match operation(transaction.db()).await {
            Ok(value) => transaction.commit().await.map(|()| value),
            Err(error) => transaction.rollback().await.and(Err(error)),
        }
    }

    pub async fn in_transaction<T, F: Future<Output = Result<T>>>(&self, operation: impl FnOnce(Db) -> F) -> Result<T> {
        if self.is_transaction() { operation(self.clone()).await } else { self.transaction(operation).await }
    }

    pub async fn in_transaction_retrying_deadlocks<T, F: Future<Output = Result<T>>>(
        &self,
        mut operation: impl FnMut(Db) -> F,
    ) -> Result<T> {
        if self.is_transaction() {
            return operation(self.clone()).await;
        }
        let mut attempt = 1;
        loop {
            match self.transaction(&mut operation).await {
                Err(error) if attempt < MAX_TRANSACTION_ATTEMPTS && is_deadlock(&error) => {
                    attempt += 1;
                }
                outcome => return outcome,
            }
        }
    }

    pub async fn xact_lock(&self, key: &str) -> Result<()> {
        self.query("SELECT pg_advisory_xact_lock(hashtext($1))", &[key.into()]).await.map(|_| ())
    }
}

fn is_deadlock(error: &Error) -> bool {
    error.is_error() && error.code() == Some(DEADLOCK_DETECTED)
}

pub struct OpenTransaction {
    db: Db,
    shared: Arc<Shared>,
}

impl OpenTransaction {
    pub fn db(&self) -> Db {
        self.db.clone()
    }

    pub async fn commit(self) -> Result<()> {
        self.shared.finish(State::Committed).await?.commit().await
    }

    pub async fn rollback(self) -> Result<()> {
        self.shared.finish(State::RolledBack).await?.rollback().await
    }
}

impl Drop for OpenTransaction {
    fn drop(&mut self) {
        if let Ok(mut state) = self.shared.0.try_write()
            && matches!(*state, State::Open(_))
        {
            *state = State::RolledBack;
        }
    }
}

enum State {
    Open(Box<dyn Transaction>),
    Committed,
    RolledBack,
}

struct Shared(RwLock<State>);

impl Shared {
    async fn finish(&self, outcome: State) -> Result<Box<dyn Transaction>> {
        match std::mem::replace(&mut *self.0.write().await, outcome) {
            State::Open(transaction) => Ok(transaction),
            State::Committed => Err(Error::plain("Transaction is already committed")),
            State::RolledBack => Err(Error::plain("Transaction is already rolled back")),
        }
    }
}

#[async_trait]
impl Connection for Shared {
    async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows> {
        match &*self.0.read().await {
            State::Open(transaction) => transaction.query(sql, params).await,
            State::Committed => Err(Error::plain("Transaction is already committed")),
            State::RolledBack => Err(Error::plain("Transaction is already rolled back")),
        }
    }

    fn origin(&self) -> Option<ForeignRef> {
        match &*self.0.try_read().ok()? {
            State::Open(transaction) => transaction.origin(),
            State::Committed | State::RolledBack => None,
        }
    }
}

#[async_trait]
impl Database for Shared {
    async fn begin(&self) -> Result<Box<dyn Transaction>> {
        Err(Error::plain("calling the transaction method for a Transaction is not supported"))
    }

    async fn dedicated(&self) -> Result<Box<dyn Connection>> {
        Err(Error::plain("calling the connection method for a Transaction is not supported"))
    }

    fn is_transaction(&self) -> bool {
        true
    }

    async fn close(&self) -> Result<()> {
        Err(Error::plain("calling the destroy method for a Transaction is not supported"))
    }
}
