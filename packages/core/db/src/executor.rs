use std::sync::Arc;

use async_trait::async_trait;
use component::Result;
use js_compat::JsValue;

use crate::SqlParam;

#[derive(Clone, Debug)]
pub struct Row {
    pub columns: Arc<[String]>,
    pub values: Vec<JsValue>,
}

#[derive(Clone, Debug, Default)]
pub struct Rows {
    pub rows: Vec<Row>,
    pub affected: Option<u64>,
}

#[async_trait]
pub trait Connection: Send + Sync {
    async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows>;
}

#[async_trait]
pub trait Transaction: Connection {
    async fn commit(self: Box<Self>) -> Result<()>;
    async fn rollback(self: Box<Self>) -> Result<()>;
}

#[async_trait]
pub trait Database: Connection {
    async fn begin(&self) -> Result<Box<dyn Transaction>>;
    async fn dedicated(&self) -> Result<Box<dyn Connection>>;
    fn is_transaction(&self) -> bool;
}
