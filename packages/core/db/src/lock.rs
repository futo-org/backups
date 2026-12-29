use component::Result;
use js_compat::JsValue;

use crate::{Connection, Db, SqlParam, params};

#[derive(Clone, Copy, Debug)]
pub enum Lock<'a> {
    Id(i32),
    Keyed(i32, &'a str),
    Hashed(&'a str),
}

impl Lock<'_> {
    fn arguments(self) -> (&'static str, Vec<SqlParam>) {
        match self {
            Self::Id(id) => ("$1", params![id].into()),
            Self::Keyed(id, key) => ("$1, hashtext($2)", params![id, key].into()),
            Self::Hashed(key) => ("hashtext($1)", params![key].into()),
        }
    }

    async fn call(self, connection: &dyn Connection, function: &str) -> Result<()> {
        let (arguments, params) = self.arguments();
        connection.query(&format!("SELECT {function}({arguments})"), &params).await.map(|_| ())
    }

    async fn try_acquire(self, connection: &dyn Connection) -> Result<bool> {
        let (arguments, params) = self.arguments();
        let sql = format!("SELECT pg_try_advisory_lock({arguments}) AS acquired");
        let row = connection.query(&sql, &params).await?.first_or_throw()?;
        Ok(row.get("acquired").and_then(JsValue::as_bool).unwrap_or(false))
    }
}

impl Db {
    pub async fn with_lock<T, F>(&self, lock: Lock<'_>, operation: impl FnOnce() -> F) -> Result<T>
    where
        F: Future<Output = Result<T>>,
    {
        let connection = self.dedicated().await?;
        let result = match lock.call(&*connection, "pg_advisory_lock").await {
            Ok(()) => operation().await,
            Err(error) => Err(error),
        };
        let released = lock.call(&*connection, "pg_advisory_unlock").await;
        if released.is_ok() {
            connection.release().await;
        }
        released.and(result)
    }

    pub async fn try_with_lock<T, F>(&self, lock: Lock<'_>, operation: impl FnOnce() -> F) -> Result<Option<T>>
    where
        F: Future<Output = Result<T>>,
    {
        let connection = self.dedicated().await?;
        if !lock.try_acquire(&*connection).await? {
            connection.release().await;
            return Ok(None);
        }
        let result = operation().await;
        let released = lock.call(&*connection, "pg_advisory_unlock").await;
        if released.is_ok() {
            connection.release().await;
        }
        released.and(result.map(Some))
    }
}
