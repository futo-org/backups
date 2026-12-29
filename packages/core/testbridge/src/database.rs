use std::sync::Arc;

use async_trait::async_trait;
use component::bridge::{Outgoing, Target, call_async, missing_property};
use component::model::tagged;
use component::{Error, ForeignRef, Result};
use db::{Connection, Database, Db, Postgres, PostgresOptions, Row, Rows, SqlParam, Transaction};
use js_compat::{JsObject, JsValue};
use yucca_api::utils::database::postgres_options;

use crate::seams::{ctx, host_if_present};
use crate::world::World;

pub fn open(value: &JsValue) -> Result<Db> {
    let reference = match value {
        JsValue::Undefined | JsValue::Null => None,
        JsValue::Object(object) => object.origin().reference(),
        JsValue::String(database) => {
            let options = PostgresOptions { database: database.clone(), ..postgres_options(&ctx()) };
            return Ok(Db::new(Postgres::new(options)));
        }
        _ => return Err(Error::type_error("expected a Kysely instance")),
    };
    Ok(Db::new(JsDatabase { reference }))
}

struct JsDatabase {
    reference: Option<u32>,
}

impl JsDatabase {
    fn reference(&self, property: &str) -> Result<u32> {
        self.reference.ok_or_else(|| missing_property(property))
    }

    async fn session(&self, operation: &'static str, property: &str) -> Result<JsSession> {
        let reference = self.reference(property)?;
        let (id, opened) = World::current().request_with_id(operation, &reference.into());
        let opened = opened.await?.as_f64().ok_or_else(|| Error::type_error("Kysely opened no connection"))?;
        Ok(JsSession { id, reference: opened as u32, finished: false })
    }
}

async fn query(reference: u32, sql: &str, params: &[SqlParam]) -> Result<Rows> {
    let payload = JsObject::new()
        .with("db", reference)
        .with("sql", sql)
        .with("parameters", JsValue::Array(params.iter().map(parameter).collect()));
    let answer = World::current().request("sql", &payload.into());
    read_rows(answer.await?)
}

fn parameter(value: &SqlParam) -> JsValue {
    match value {
        SqlParam::Null => JsValue::Null,
        SqlParam::Text(text) => text.as_str().into(),
        SqlParam::Json(text) => tagged("$json", text.as_str()),
        SqlParam::Array(values) => values.clone().into(),
        SqlParam::Number(value) => (*value).into(),
        SqlParam::Bool(value) => (*value).into(),
        SqlParam::Timestamp(at) => (*at).into(),
    }
}

fn read_rows(answer: JsValue) -> Result<Rows> {
    let affected = answer.get("affected").and_then(JsValue::as_f64).map(|affected| affected as u64);
    let JsValue::Object(mut answer) = answer else {
        return Ok(Rows::default());
    };
    let Some(JsValue::Array(objects)) = answer.remove("rows") else {
        return Ok(Rows { rows: Vec::new(), affected });
    };
    let mut columns: Arc<[String]> = Arc::new([]);
    let rows = objects.into_iter().filter_map(|row| match row {
        JsValue::Object(row) => Some(read_row(row, &mut columns)),
        _ => None,
    });
    Ok(Rows { rows: rows.collect(), affected })
}

fn read_row(row: JsObject, columns: &mut Arc<[String]>) -> Row {
    let (names, values): (Vec<_>, Vec<_>) = row.into_entries().unzip();
    if **columns != names {
        *columns = names.into();
    }
    Row { columns: columns.clone(), values }
}

#[async_trait]
impl Connection for JsDatabase {
    async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows> {
        query(self.reference("executeQuery")?, sql, params).await
    }

    fn origin(&self) -> Option<ForeignRef> {
        self.reference.map(ForeignRef)
    }
}

#[async_trait]
impl Database for JsDatabase {
    async fn begin(&self) -> Result<Box<dyn Transaction>> {
        self.session("transaction", "transaction").await.map(|session| Box::new(session) as _)
    }

    async fn dedicated(&self) -> Result<Box<dyn Connection>> {
        self.session("connection", "connection").await.map(|session| Box::new(session) as _)
    }

    fn is_transaction(&self) -> bool {
        self.reference.is_some_and(|reference| {
            World::current().ask("transaction.is", &reference.into()).as_bool().unwrap_or_default()
        })
    }

    async fn close(&self) -> Result<()> {
        call_async(Target::Object(self.reference("destroy")?), "destroy", Outgoing::default()).await
    }
}

struct JsSession {
    id: u64,
    reference: u32,
    finished: bool,
}

impl JsSession {
    async fn finish(mut self: Box<Self>, commit: bool) -> Result<()> {
        self.finished = true;
        let payload = JsValue::Array(vec![(self.id as f64).into(), commit.into()].into());
        let finished = World::current().request("session.end", &payload);
        finished.await.map(|_| ())
    }
}

impl Drop for JsSession {
    fn drop(&mut self) {
        if !self.finished {
            host_if_present(|world| {
                world.host("session.abandon", self.id, "");
            });
        }
    }
}

#[async_trait]
impl Connection for JsSession {
    async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows> {
        query(self.reference, sql, params).await
    }

    async fn release(self: Box<Self>) {
        let _ = self.finish(true).await;
    }

    fn origin(&self) -> Option<ForeignRef> {
        Some(ForeignRef(self.reference))
    }
}

#[async_trait]
impl Transaction for JsSession {
    async fn commit(self: Box<Self>) -> Result<()> {
        self.finish(true).await
    }

    async fn rollback(self: Box<Self>) -> Result<()> {
        self.finish(false).await
    }
}
