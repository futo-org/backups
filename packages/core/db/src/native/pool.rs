use std::collections::VecDeque;
use std::hash::{BuildHasher, RandomState};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};
use std::time::Duration;

use async_trait::async_trait;
use component::{Error, Result};
use js_compat::{JsObject, JsValue, stringify};
use tokio::net::TcpStream;
use tokio::runtime::Handle;
use tokio::sync::{Mutex as FairMutex, OwnedSemaphorePermit, Semaphore, oneshot};
use tokio::time::Instant;
use tokio_postgres::config::SslMode;
use tokio_postgres::error::DbError;
use tokio_postgres::tls::NoTlsStream;
use tokio_postgres::{AsyncMessage, Client, Config, NoTls};

use super::error::{Address, from_connect, from_server, io_error};
use super::session::Session;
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
    places: Arc<Semaphore>,
    queue: Mutex<Queue>,
    observer: Arc<dyn Observer>,
}

/// Like in postgres.js the queries wait in one line. Whichever connection is ready first, new or freed, goes to the query
/// that has waited longest, so a caller never overtakes the ones that wait while connections open.
#[derive(Default)]
struct Queue {
    idle: VecDeque<Session>,
    waiting: VecDeque<Waiter>,
    last_waiter: u64,
    is_closing: bool,
}

struct Waiter {
    id: u64,
    outcome: oneshot::Sender<Result<Lease>>,
}

impl Queue {
    fn take_idle(&mut self) -> Option<Session> {
        std::iter::from_fn(|| self.idle.pop_front()).find(Session::reusable)
    }

    fn wait(&mut self) -> (u64, oneshot::Receiver<Result<Lease>>) {
        let (outcome, lease) = oneshot::channel();
        self.last_waiter += 1;
        self.waiting.push_back(Waiter { id: self.last_waiter, outcome });
        (self.last_waiter, lease)
    }

    fn first_waiting(&mut self) -> Option<&Waiter> {
        self.waiting.retain(|waiter| !waiter.outcome.is_closed());
        self.waiting.front()
    }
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
            places: Arc::new(Semaphore::new(options.max_connections)),
            queue: Mutex::default(),
            observer: options.observer,
        }))
    }

    pub async fn close(&self) {
        let idle = {
            let mut queue = self.0.queue();
            queue.is_closing = true;
            std::mem::take(&mut queue.idle)
        };
        for Session { client, driver, .. } in idle {
            drop(client);
            let _ = driver.await;
        }
        let everything = u32::try_from(self.0.max_connections).unwrap_or(u32::MAX);
        let _places = self.0.places.acquire_many(everything).await;
        self.0.places.close();
        self.0.queue().waiting.clear();
    }

    async fn lease(&self) -> Result<Lease> {
        let (id, lease) = {
            let mut queue = self.0.queue();
            if queue.is_closing {
                return Err(destroyed());
            }
            if let Some(session) = queue.take_idle() {
                return Ok(Lease::new(session, self.0.clone()));
            }
            queue.wait()
        };
        self.0.open_for(id);
        lease.await.unwrap_or_else(|_| Err(destroyed()))
    }
}

fn destroyed() -> Error {
    Error::plain("driver has already been destroyed")
}

fn random_lifetime() -> Duration {
    Duration::from_secs(MIN_LIFETIME_SECONDS + RandomState::new().hash_one(0) % MIN_LIFETIME_SECONDS)
}

impl Pool {
    fn queue(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn open_for(self: &Arc<Self>, waiter: u64) {
        let (Ok(permit), Ok(runtime)) = (self.places.clone().try_acquire_owned(), Handle::try_current()) else {
            return;
        };
        let place = Place { pool: Arc::downgrade(self), permit: Some(permit) };
        let pool = self.clone();
        runtime.spawn(async move {
            match pool.connect().await {
                Ok(opened) => pool.release(pool.start(opened, place)),
                Err(error) => pool.refuse(waiter, error),
            }
        });
    }

    fn refuse(&self, id: u64, error: Error) {
        let mut queue = self.queue();
        let position = queue.waiting.iter().position(|waiter| waiter.id == id);
        if let Some(waiter) = position.and_then(|position| queue.waiting.remove(position)) {
            let _ = waiter.outcome.send(Err(error));
        }
    }

    fn release(self: &Arc<Self>, session: Session) {
        let mut queue = self.queue();
        if queue.first_waiting().is_some()
            && let Some(waiter) = queue.waiting.pop_front()
        {
            drop(queue);
            let _ = waiter.outcome.send(Ok(Lease::new(session, self.clone())));
        } else if !queue.is_closing {
            queue.idle.push_back(session);
        }
    }

    /// postgres.js connects again, without a limit, when the server hangs up before it is ready.
    async fn connect(&self) -> Result<Opened> {
        loop {
            let opening = tokio::time::timeout(CONNECT_TIMEOUT, self.open()).await;
            if let Some(opened) = opening.unwrap_or_else(|_| Err(self.address.timed_out()))? {
                return Ok(opened);
            }
        }
    }

    async fn open(&self) -> Result<Option<Opened>> {
        let socket = host::net::connect(&self.address.host, self.address.port).await?;
        match self.config.connect_raw(socket, NoTls).await {
            Ok(opened) => Ok(Some(opened)),
            Err(error) if error.is_closed() => Ok(None),
            Err(error) => Err(from_connect(&error, &self.address)),
        }
    }

    fn start(&self, (client, connection): Opened, place: Place) -> Session {
        let lost = Arc::new(OnceLock::new());
        let driver = Driver {
            observer: self.observer.clone(),
            address: self.address.clone(),
            lost: lost.clone(),
            _place: place,
        };
        Session {
            client,
            driver: tokio::spawn(driver.run(connection)),
            expires: Instant::now() + self.lifetime,
            address: self.address.clone(),
            broken: AtomicBool::new(false),
            lost,
            statements: Statements::default(),
        }
    }
}

type Opened = (Client, tokio_postgres::Connection<TcpStream, NoTlsStream>);

/// The place of a connection in its pool. The driver keeps it, so an abandoned connection counts against the limit until
/// the server has finished the query that is still running on it. The free place goes to a query that still waits.
struct Place {
    pool: Weak<Pool>,
    permit: Option<OwnedSemaphorePermit>,
}

impl Drop for Place {
    fn drop(&mut self) {
        drop(self.permit.take());
        let Some(pool) = self.pool.upgrade() else {
            return;
        };
        let waiting = pool.queue().first_waiting().map(|waiter| waiter.id);
        if let Some(id) = waiting {
            pool.open_for(id);
        }
    }
}

struct Driver {
    observer: Arc<dyn Observer>,
    address: Arc<Address>,
    lost: Arc<OnceLock<Error>>,
    _place: Place,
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
}

impl Lease {
    fn new(session: Session, pool: Arc<Pool>) -> Self {
        Self {
            session: Some(session),
            pool,
            turn: FairMutex::default(),
            running: AtomicUsize::new(0),
            stateless: AtomicBool::new(true),
        }
    }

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
        if let Some(session) = self.session.take().filter(|session| reusable && session.reusable()) {
            self.pool.release(session);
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
