use std::collections::HashMap;
use std::hash::{BuildHasher, Hash, Hasher, RandomState};
use std::sync::{Mutex, MutexGuard, PoisonError};

use tokio_postgres::Statement;
use tokio_postgres::types::Type;

const CAPACITY: usize = 256;
const MAX_LENGTH: usize = 8192;

struct Entry {
    sql: Box<str>,
    statement: Statement,
}

#[derive(Default)]
pub struct Statements {
    hasher: RandomState,
    entries: Mutex<HashMap<u64, Entry>>,
}

impl Statements {
    pub fn key(&self, sql: &str, types: impl Iterator<Item = Type>) -> u64 {
        let mut state = self.hasher.build_hasher();
        sql.hash(&mut state);
        types.for_each(|kind| kind.oid().hash(&mut state));
        state.finish()
    }

    pub fn get(&self, key: u64, sql: &str) -> Option<Statement> {
        self.entries().get(&key).filter(|entry| *entry.sql == *sql).map(|entry| entry.statement.clone())
    }

    pub fn insert(&self, key: u64, sql: &str, statement: Statement) {
        if sql.len() > MAX_LENGTH {
            return;
        }
        let mut entries = self.entries();
        if entries.len() >= CAPACITY {
            entries.clear();
        }
        entries.insert(key, Entry { sql: sql.into(), statement });
    }

    pub fn remove(&self, key: u64) {
        self.entries().remove(&key);
    }

    fn entries(&self) -> MutexGuard<'_, HashMap<u64, Entry>> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
