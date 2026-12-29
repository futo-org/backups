use std::hash::{BuildHasher, RandomState};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use component::{Error, Result};
use js_compat::{JsObject, JsValue, stringify};
use tokio::net::TcpStream;
use tokio::sync::{Mutex as FairMutex, OwnedSemaphorePermit, Semaphore};
use tokio::time::Instant;
use tokio_postgres::config::SslMode;
use tokio_postgres::error::DbError;
use tokio_postgres::tls::NoTlsStream;
use tokio_postgres::{AsyncMessage, Config, NoTls};

use super::error::{Address, from_connect, from_server, io_error};
use super::session::{Occupancy, Session};
use super::statements::Statements;
use crate::{Connection, Database, Rows, SqlParam, Transaction};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const MIN_LIFETIME_SECONDS: u64 = 30 * 60;

#[derive(Clone)]
pub struct PostgresOptions {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub database: String,
    pub application_name: String,
    pub max_connections: usize,
    pub observer: Arc<dyn Observer>,
}

impl Default for PostgresOptions {
    fn default() -> Self {
        Self {
            host: "localhost".to_owned(),
            port: 5432,
            username: "postgres".to_owned(),
            password: String::new(),
            database: "postgres".to_owned(),
            application_name: "postgres.js".to_owned(),
            max_connections: 10,
            observer: Arc::new(StderrObserver),
        }
    }
}

pub struct QueryEvent<'a> {
    pub duration: Duration,
    pub sql: &'a str,
    pub params: &'a [SqlParam],
}

pub struct Notice {
    pub severity: String,
    pub content: Error,
}

pub trait Observer: Send + Sync {
    fn query_failed(&self, event: &QueryEvent<'_>, error: &Error);
    fn query_succeeded(&self, _event: &QueryEvent<'_>) {}
    fn notice(&self, notice: &Notice);
}

pub struct StderrObserver;

impl Observer for StderrObserver {
    fn query_failed(&self, event: &QueryEvent<'_>, error: &Error) {
        let entry = JsObject::new()
            .with("durationMs", event.duration.as_secs_f64() * 1000.0)
            .with("error", describe(error))
            .with("sql", event.sql)
            .with("params", event.params.iter().map(loggable).collect::<Vec<_>>());
        eprintln!("Query failed: {}", stringify(&entry.into()).unwrap_or_default());
    }

    fn notice(&self, notice: &Notice) {
        if notice.severity != "NOTICE" {
            eprintln!("Postgres notice: {}", stringify(&describe(&notice.content).into()).unwrap_or_default());
        }
    }
}

fn describe(error: &Error) -> JsObject {
    let mut entry = JsObject::new().with("message", error.message()).with("code", error.code());
    entry.extend(error.fields().clone());
    entry
}

fn loggable(param: &SqlParam) -> JsValue {
    match param {
        SqlParam::Null => JsValue::Null,
        SqlParam::Text(text) | SqlParam::Json(text) => text.as_str().into(),
        SqlParam::Array(values) => values.clone().into(),
        SqlParam::Number(value) => (*value).into(),
        SqlParam::Bool(value) => (*value).into(),
        SqlParam::Timestamp(date) => (*date).into(),
    }
}

#[derive(Clone)]
pub struct Postgres(Arc<Pool>);

struct Pool {
    config: Config,
    address: Arc<Address>,
    max_connections: usize,
    lifetime: Duration,
    permits: Arc<Semaphore>,
    idle: Mutex<Vec<Session>>,
    observer: Arc<dyn Observer>,
}

impl Postgres {
    pub fn new(options: PostgresOptions) -> Self {
        let mut config = Config::new();
        config
            .user(options.username)
            .password(options.password)
            .dbname(options.database)
            .application_name(options.application_name)
            .options("-c TimeZone=UTC -c plan_cache_mode=force_custom_plan")
            .ssl_mode(SslMode::Disable);
        Self(Arc::new(Pool {
            config,
            address: Arc::new(Address { host: options.host, port: options.port }),
            max_connections: options.max_connections,
            lifetime: random_lifetime(),
            permits: Arc::new(Semaphore::new(options.max_connections)),
            idle: Mutex::default(),
            observer: options.observer,
        }))
    }

    pub async fn close(&self) {
        let everything = u32::try_from(self.0.max_connections).unwrap_or(u32::MAX);
        let _idle = self.0.permits.acquire_many(everything).await;
        self.0.permits.close();
        let sessions = std::mem::take(&mut *self.0.idle());
        for Session { client, driver, .. } in sessions {
            drop(client);
            let _ = driver.await;
        }
    }

    async fn lease(&self) -> Result<Lease> {
        let permit = self.0.permits.clone().acquire_owned().await;
        let permit = permit.map_err(|_| Error::plain("driver has already been destroyed"))?;
        let pooled = self.0.take_idle();
        let session = match pooled {
            Some(session) => session,
            None => self.0.connect().await?,
        };
        Ok(Lease {
            session: Some(session),
            pool: self.0.clone(),
            turn: FairMutex::default(),
            running: AtomicUsize::new(0),
            stateless: AtomicBool::new(true),
            permit: Some(permit),
        })
    }
}

fn random_lifetime() -> Duration {
    Duration::from_secs(MIN_LIFETIME_SECONDS + RandomState::new().hash_one(0) % MIN_LIFETIME_SECONDS)
}

impl Pool {
    fn idle(&self) -> std::sync::MutexGuard<'_, Vec<Session>> {
        self.idle.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take_idle(&self) -> Option<Session> {
        let mut idle = self.idle();
        std::iter::from_fn(|| idle.pop()).find(Session::reusable)
    }

    /// postgres.js connects again, without a limit, when the server hangs up before it is ready.
    async fn connect(&self) -> Result<Session> {
        loop {
            let opening = tokio::time::timeout(CONNECT_TIMEOUT, self.open()).await;
            if let Some(session) = opening.unwrap_or_else(|_| Err(self.address.timed_out()))? {
                return Ok(session);
            }
        }
    }

    async fn open(&self) -> Result<Option<Session>> {
        let socket = host::net::connect(&self.address.host, self.address.port).await?;
        let (client, connection) = match self.config.connect_raw(socket, NoTls).await {
            Ok(connected) => connected,
            Err(error) if error.is_closed() => return Ok(None),
            Err(error) => return Err(from_connect(&error, &self.address)),
        };
        let occupancy = Occupancy::default();
        let lost = Arc::new(OnceLock::new());
        let driver = Driver {
            observer: self.observer.clone(),
            address: self.address.clone(),
            lost: lost.clone(),
            _occupancy: occupancy.clone(),
        };
        Ok(Some(Session {
            client,
            driver: tokio::spawn(driver.run(connection)),
            occupancy,
            expires: Instant::now() + self.lifetime,
            address: self.address.clone(),
            broken: AtomicBool::new(false),
            lost,
            statements: Statements::default(),
        }))
    }
}

struct Driver {
    observer: Arc<dyn Observer>,
    address: Arc<Address>,
    lost: Arc<OnceLock<Error>>,
    _occupancy: Occupancy,
}

impl Driver {
    async fn run(self, mut connection: tokio_postgres::Connection<TcpStream, NoTlsStream>) {
        while let Some(message) = std::future::poll_fn(|context| connection.poll_message(context)).await {
            match message {
                Ok(AsyncMessage::Notice(notice)) => self.report(&notice),
                Ok(_) => {}
                Err(error) => {
                    if let Some(cause) = io_error(&error) {
                        let _ = self.lost.set(self.address.interrupted(cause));
                    }
                    return;
                }
            }
        }
    }

    fn report(&self, notice: &DbError) {
        let severity = notice.parsed_severity().map_or_else(|| notice.severity().to_owned(), |s| s.to_string());
        self.observer.notice(&Notice { severity, content: from_server(notice) });
    }
}

/// Goes back to the pool only when no query was abandoned halfway and no session state is left; otherwise dropping the
/// client closes the connection, which makes the server roll back and release every lock. Queries issued at once run in
/// the order of their first poll, as postgres.js runs them.
struct Lease {
    session: Option<Session>,
    pool: Arc<Pool>,
    turn: FairMutex<()>,
    running: AtomicUsize,
    stateless: AtomicBool,
    permit: Option<OwnedSemaphorePermit>,
}

impl Lease {
    async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows> {
        let session = self.session.as_ref().ok_or_else(|| Error::plain("connection already released"))?;
        let started = Instant::now();
        let turn = self.turn.lock().await;
        self.running.fetch_add(1, Ordering::Relaxed);
        let result = session.query(sql, params, !self.stateless.load(Ordering::Relaxed)).await;
        self.running.fetch_sub(1, Ordering::Relaxed);
        drop(turn);
        let event = QueryEvent { duration: started.elapsed(), sql, params };
        match &result {
            Ok(_) => self.pool.observer.query_succeeded(&event),
            Err(error) => self.pool.observer.query_failed(&event, error),
        }
        result
    }

    fn set_stateless(&self, stateless: bool) {
        self.stateless.store(stateless, Ordering::Relaxed);
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let reusable = *self.running.get_mut() == 0 && *self.stateless.get_mut();
        let Some(session) = self.session.take() else {
            return;
        };
        if reusable && session.reusable() {
            self.pool.idle().push(session);
        } else {
            session.occupancy.hold(self.permit.take());
        }
    }
}

#[async_trait]
impl Connection for Postgres {
    async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows> {
        self.lease().await?.query(sql, params).await
    }
}

#[async_trait]
impl Database for Postgres {
    async fn begin(&self) -> Result<Box<dyn Transaction>> {
        let lease = self.lease().await?;
        lease.set_stateless(false);
        lease.query("begin", &[]).await?;
        Ok(Box::new(lease))
    }

    async fn dedicated(&self) -> Result<Box<dyn Connection>> {
        let lease = self.lease().await?;
        lease.set_stateless(false);
        Ok(Box::new(lease))
    }

    fn is_transaction(&self) -> bool {
        false
    }

    async fn close(&self) -> Result<()> {
        Postgres::close(self).await;
        Ok(())
    }
}

#[async_trait]
impl Connection for Lease {
    async fn query(&self, sql: &str, params: &[SqlParam]) -> Result<Rows> {
        Lease::query(self, sql, params).await
    }

    async fn release(self: Box<Self>) {
        self.set_stateless(true);
    }
}

#[async_trait]
impl Transaction for Lease {
    async fn commit(self: Box<Self>) -> Result<()> {
        if let Err(error) = Lease::query(&self, "commit", &[]).await {
            self.rollback().await?;
            return Err(error);
        }
        self.set_stateless(true);
        Ok(())
    }

    async fn rollback(self: Box<Self>) -> Result<()> {
        Lease::query(&self, "rollback", &[]).await?;
        self.set_stateless(true);
        Ok(())
    }
}
