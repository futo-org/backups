use std::borrow::Cow;
use std::error::Error as StdError;
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use bytes::BytesMut;
use component::{Error, Result};
use futures::TryStreamExt;
use js_compat::{JsDate, JsValue, Zone, number_to_string, parse_date, stringify};
use tokio::sync::OwnedSemaphorePermit;
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_postgres::types::{Format, IsNull, Kind, ToSql, Type, to_sql_checked};
use tokio_postgres::{Client, Column, RowStream, Statement};

use super::decode::{Codec, Raw};
use super::error::{Address, ends_connection, from_query};
use super::statements::Statements;
use crate::{Row, Rows, SqlParam};

const MAX_PARAMETERS: usize = 65534;

/// The place of a connection in its pool. The driver shares it, so an abandoned connection counts against the limit until
/// the server has finished the query that is still running on it.
#[derive(Clone, Default)]
pub struct Occupancy(Arc<Mutex<Option<OwnedSemaphorePermit>>>);

impl Occupancy {
    pub fn hold(&self, permit: Option<OwnedSemaphorePermit>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = permit;
    }
}

pub struct Session {
    pub client: Client,
    pub driver: JoinHandle<()>,
    pub occupancy: Occupancy,
    pub expires: Instant,
    pub address: Arc<Address>,
    pub broken: AtomicBool,
    pub lost: Arc<OnceLock<Error>>,
    pub statements: Statements,
}

impl Session {
    pub fn reusable(&self) -> bool {
        !self.client.is_closed() && !self.broken.load(Ordering::Relaxed) && Instant::now() < self.expires
    }

    pub async fn query(&self, sql: &str, params: &[SqlParam], in_transaction: bool) -> Result<Rows> {
        if params.len() >= MAX_PARAMETERS {
            return Err(Error::plain("MAX_PARAMETERS_EXCEEDED: Max number of parameters (65534) exceeded")
                .with_code("MAX_PARAMETERS_EXCEEDED"));
        }
        let stream = self.start(sql, params, in_transaction).await.map_err(|error| self.failure(&error))?;
        self.collect(stream).await
    }

    /// postgres.js parses every query again, so it never sees a statement whose types a migration has changed since. A
    /// remembered statement that fails before it starts is therefore forgotten and prepared again. Inside a transaction
    /// that failure could not be repaired, so only a statement without types is remembered there.
    async fn start(
        &self,
        sql: &str,
        params: &[SqlParam],
        in_transaction: bool,
    ) -> Result<RowStream, tokio_postgres::Error> {
        let may_remember = |statement: &Statement| {
            !in_transaction || (statement.params().is_empty() && statement.columns().is_empty())
        };
        let key = self.statements.key(sql, declared_types(params));
        if let Some(statement) = self.statements.get(key, sql).filter(may_remember) {
            match self.execute(&statement, params).await {
                Err(error) if error.as_db_error().is_some() => self.statements.remove(key),
                outcome => return outcome,
            }
        }
        let types: Vec<Type> = declared_types(params).collect();
        let statement = self.client.prepare_typed(sql, &types).await?;
        if may_remember(&statement) {
            self.statements.insert(key, sql, statement.clone());
        }
        self.execute(&statement, params).await
    }

    async fn execute(&self, statement: &Statement, params: &[SqlParam]) -> Result<RowStream, tokio_postgres::Error> {
        self.client.query_raw(statement, params.iter().map(Bound)).await
    }

    fn failure(&self, error: &tokio_postgres::Error) -> Error {
        if ends_connection(error) {
            self.broken.store(true, Ordering::Relaxed);
        }
        let lost = self.lost.get().filter(|_| error.is_closed()).cloned();
        lost.unwrap_or_else(|| from_query(error, &self.address))
    }

    async fn collect(&self, stream: RowStream) -> Result<Rows> {
        let mut stream = pin!(stream);
        let mut result = Rows::default();
        let mut layout: Option<Layout> = None;
        while let Some(row) = stream.try_next().await.map_err(|error| self.failure(&error))? {
            let layout = match &layout {
                Some(layout) => layout,
                None => layout.insert(Layout::new(row.columns())?),
            };
            result.rows.push(layout.decode(&row)?);
        }
        result.affected = stream.rows_affected();
        Ok(result)
    }
}

struct Layout {
    names: Arc<[String]>,
    codecs: Vec<Codec>,
}

impl Layout {
    fn new(columns: &[Column]) -> Result<Self> {
        let codecs = columns
            .iter()
            .map(|column| {
                Codec::for_type(column.type_()).ok_or_else(|| {
                    Error::plain(format!("Column \"{}\" has unsupported type {}", column.name(), column.type_()))
                })
            })
            .collect::<Result<_>>()?;
        Ok(Self { names: columns.iter().map(|column| column.name().to_owned()).collect(), codecs })
    }

    fn decode(&self, row: &tokio_postgres::Row) -> Result<Row> {
        let values = self
            .codecs
            .iter()
            .enumerate()
            .map(|(index, codec)| {
                let raw = row.try_get::<_, Raw<'_>>(index).ok()?;
                raw.0.map_or(Some(JsValue::Null), |raw| codec.decode(raw))
            })
            .collect::<Option<_>>()
            .ok_or_else(|| Error::plain("Malformed value in query result"))?;
        Ok(Row { columns: self.names.clone(), values })
    }
}

fn declared_types(params: &[SqlParam]) -> impl Iterator<Item = Type> {
    params.iter().map(|param| Bound(param).declared_type())
}

#[derive(Debug)]
struct Bound<'a>(&'a SqlParam);

impl Bound<'_> {
    fn declared_type(&self) -> Type {
        match self.0 {
            SqlParam::Bool(_) => Type::BOOL,
            SqlParam::Timestamp(_) => Type::TIMESTAMPTZ,
            SqlParam::Null | SqlParam::Text(_) | SqlParam::Number(_) | SqlParam::Json(_) | SqlParam::Array(_) => {
                Type::UNKNOWN
            }
        }
    }
}

/// postgres.js picks the serializer by the type the server inferred, whatever the type of the value is.
fn serialize<'a>(text: &'a str, target: &Type) -> Result<Cow<'a, str>> {
    Ok(match *target {
        Type::JSON | Type::JSONB => stringify(&text.into()).unwrap_or_default().into(),
        Type::BOOL => "f".into(),
        Type::DATE | Type::TIMESTAMP | Type::TIMESTAMPTZ => {
            parse_date(text, &Zone::utc()).ok_or_else(invalid_time)?.to_iso_string().into()
        }
        _ => text.into(),
    })
}

fn serialize_number(value: f64, target: &Type) -> Result<String> {
    Ok(match *target {
        Type::JSON | Type::JSONB => stringify(&value.into()).unwrap_or_default(),
        Type::BOOL => "f".to_owned(),
        Type::DATE | Type::TIMESTAMP | Type::TIMESTAMPTZ => {
            JsDate::from_f64(value).ok_or_else(invalid_time)?.to_iso_string()
        }
        _ => number_to_string(value),
    })
}

fn serialize_array(values: &[String], target: &Type) -> String {
    match target.kind() {
        Kind::Array(_) => array_literal(values),
        _ if matches!(*target, Type::JSON | Type::JSONB) => stringify(&values.to_vec().into()).unwrap_or_default(),
        _ => values.join(","),
    }
}

fn array_literal(values: &[String]) -> String {
    let mut literal = String::from("{");
    for (index, value) in values.iter().enumerate() {
        if index > 0 {
            literal.push(',');
        }
        literal.push('"');
        for character in value.chars() {
            if matches!(character, '"' | '\\') {
                literal.push('\\');
            }
            literal.push(character);
        }
        literal.push('"');
    }
    literal.push('}');
    literal
}

fn invalid_time() -> Error {
    Error::new("RangeError", "Invalid time value")
}

impl ToSql for Bound<'_> {
    fn to_sql(&self, target: &Type, out: &mut BytesMut) -> Result<IsNull, Box<dyn StdError + Sync + Send>> {
        match self.0 {
            SqlParam::Null => return Ok(IsNull::Yes),
            SqlParam::Text(text) => out.extend_from_slice(serialize(text, target)?.as_bytes()),
            SqlParam::Number(value) => out.extend_from_slice(serialize_number(*value, target)?.as_bytes()),
            SqlParam::Json(text) => out.extend_from_slice(text.as_bytes()),
            SqlParam::Array(values) => out.extend_from_slice(serialize_array(values, target).as_bytes()),
            SqlParam::Bool(value) => out.extend_from_slice(if *value { b"t" } else { b"f" }),
            SqlParam::Timestamp(date) => out.extend_from_slice(date.to_iso_string().as_bytes()),
        }
        Ok(IsNull::No)
    }

    fn accepts(_: &Type) -> bool {
        true
    }

    fn encode_format(&self, _: &Type) -> Format {
        Format::Text
    }

    to_sql_checked!();
}
