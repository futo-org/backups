use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::OwnedMutexGuard;
use tokio::time::{Instant, sleep, sleep_until};

use super::connection::{Connection, DEFAULT_LIFETIME, Kept};
use super::http2::Session;

#[derive(Default)]
struct Origin {
    /// In the order they were opened, which is the order undici looks for a free one.
    idle: Vec<Idle>,
    session: Option<Session>,
    speaks_http1: bool,
    /// Held while the first connection tells which protocol the server speaks.
    probe: Arc<tokio::sync::Mutex<()>>,
}

struct Idle {
    id: u64,
    connection: Connection,
    expires: Instant,
}

pub enum Free {
    Http1(u64, Connection),
    Http2(Session),
}

#[derive(Clone, Default)]
pub struct Pool(Arc<Shared>);

#[derive(Default)]
struct Shared {
    origins: Mutex<HashMap<String, Origin>>,
    opened: AtomicU64,
}

impl Pool {
    fn origins(&self) -> MutexGuard<'_, HashMap<String, Origin>> {
        self.0.origins.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change<T>(&self, origin: &str, change: impl FnOnce(&mut Origin) -> T) -> T {
        change(self.origins().entry(origin.to_owned()).or_default())
    }

    pub fn next_id(&self) -> u64 {
        self.0.opened.fetch_add(1, Ordering::Relaxed)
    }

    pub fn take(&self, origin: &str) -> Option<Free> {
        let mut origins = self.origins();
        let known = origins.get_mut(origin)?;
        if let Some(session) = known.session.as_ref().filter(|session| session.is_open()) {
            return Some(Free::Http2(session.clone()));
        }
        while !known.idle.is_empty() {
            let Idle { id, mut connection, expires } = known.idle.remove(0);
            if expires > Instant::now() && connection.is_usable() {
                return Some(Free::Http1(id, connection));
            }
        }
        None
    }

    pub async fn probe(&self, origin: &str) -> Option<OwnedMutexGuard<()>> {
        let probe = self.change(origin, |known| (!known.speaks_http1).then(|| known.probe.clone()))?;
        Some(probe.lock_owned().await)
    }

    pub fn learn_http1(&self, origin: &str) {
        self.change(origin, |known| known.speaks_http1 = true);
    }

    pub fn share(&self, origin: &str, session: Session) {
        self.change(origin, |known| known.session = Some(session));
    }

    /// Closes the session unless another stream is opened on it soon.
    pub fn rest(&self, origin: &str, session: &Session) {
        let (pool, origin, opened) = (self.clone(), origin.to_owned(), session.opened());
        tokio::spawn(async move {
            sleep(DEFAULT_LIFETIME).await;
            pool.change(&origin, |known| known.session.take_if(|session| session.opened() == opened));
        });
    }

    pub fn keep(&self, origin: &str, id: u64, Kept { connection, lifetime }: Kept) {
        let expires = Instant::now() + lifetime;
        self.change(origin, |known| {
            let position = known.idle.partition_point(|other| other.id < id);
            known.idle.insert(position, Idle { id, connection, expires });
        });
        let (pool, origin) = (self.clone(), origin.to_owned());
        tokio::spawn(async move {
            sleep_until(expires).await;
            pool.change(&origin, |known| known.idle.retain(|idle| idle.expires > expires));
        });
    }
}
