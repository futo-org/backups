use std::sync::Arc;

use async_trait::async_trait;
use component::model::{mismatch, tagged, untag};
use component::{Error, ForeignRef, FromJs, Model, Result, ToJs};
use js_compat::{JsObject, JsValue};

use crate::SqlParam;

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub columns: Arc<[String]>,
    pub values: Vec<JsValue>,
}

impl Row {
    pub fn get(&self, column: &str) -> Option<&JsValue> {
        self.position(column).map(|index| &self.values[index])
    }

    pub fn take(&mut self, column: &str) -> Option<JsValue> {
        self.position(column).map(|index| std::mem::take(&mut self.values[index]))
    }

    pub fn into_object(self) -> JsObject {
        self.columns.iter().map(String::as_str).zip(self.values).collect()
    }

    fn position(&self, column: &str) -> Option<usize> {
        self.columns.iter().rposition(|name| name == column)
    }
}

pub trait FromRow: Sized {
    fn from_row(row: Row) -> Result<Self>;
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Rows {
    pub rows: Vec<Row>,
    pub affected: Option<u64>,
}

impl Rows {
    pub fn first(self) -> Option<Row> {
        self.rows.into_iter().next()
    }

    pub fn first_or_throw(self) -> Result<Row> {
        self.first().ok_or_else(|| Error::new("NoResultError", "no result").with_name("Error"))
    }

    pub fn take_first<T: FromRow>(self) -> Result<Option<T>> {
        self.first().map(T::from_row).transpose()
    }

    pub fn take_first_or_throw<T: FromRow>(self) -> Result<T> {
        T::from_row(self.first_or_throw()?)
    }

    pub fn collect<T: FromRow>(self) -> Result<Vec<T>> {
        self.rows.into_iter().map(T::from_row).collect()
    }

    pub fn affected(&self) -> u64 {
        self.affected.unwrap_or(0)
    }

    pub fn into_objects(self) -> impl Iterator<Item = JsObject> {
        self.rows.into_iter().map(Row::into_object)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RowCount(pub u64);

impl ToJs for RowCount {
    fn to_js(&self) -> JsValue {
        tagged("$big", self.0.to_string())
    }
}

impl FromJs for RowCount {
    fn from_js(value: JsValue) -> Result<Self> {
        let count = untag(&value, "$big").and_then(JsValue::as_str).and_then(|count| count.parse().ok());
        count.map(Self).ok_or_else(|| mismatch("a bigint", &value))
    }
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub struct UpdateResult {
    pub num_updated_rows: RowCount,
}

impl From<Rows> for UpdateResult {
    fn from(rows: Rows) -> Self {
        Self { num_updated_rows: RowCount(rows.affected()) }
    }
}

#[async_trait]
pub trait Connection: Send + Sync {
    async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows>;

    /// Returns a dedicated connection to its pool. A connection dropped without it may still hold session state, so
    /// the executor must close it instead.
    async fn release(self: Box<Self>) {}

    fn origin(&self) -> Option<ForeignRef> {
        None
    }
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
    async fn close(&self) -> Result<()>;
}
