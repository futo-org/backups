use std::num::NonZeroUsize;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use component::{Ctx, Error, Foreign, FromJs, Model, Result, ToJs, component};
use js_compat::{JsDate, JsValue};
use lru::LruCache;

use crate::dto::api::auth::AuthDto;
use crate::env::ApiEnv;

const MAX_ENTRIES: NonZeroUsize = NonZeroUsize::new(10_000).unwrap();

/// A field that every copy of a cached token shares, because the service updates the token the cache holds.
#[derive(Debug, Default)]
pub struct Shared<T>(Arc<Mutex<T>>);

impl<T: Clone> Shared<T> {
    pub fn new(value: T) -> Self {
        Self(Arc::new(Mutex::new(value)))
    }

    pub fn get(&self) -> T {
        lock(&self.0).clone()
    }

    pub fn set(&self, value: T) {
        *lock(&self.0) = value;
    }
}

impl<T> Clone for Shared<T> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<T: Clone + ToJs> ToJs for Shared<T> {
    fn to_js(&self) -> JsValue {
        self.get().into_js()
    }
}

impl<T: Clone + FromJs> FromJs for Shared<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        T::from_js(value).map(Self::new)
    }
}

#[derive(Clone, Debug, Model)]
pub struct CachedApiToken {
    pub id: String,
    pub auth: Foreign<Arc<AuthDto>>,
    pub expires_at: Option<JsDate>,
    pub last_used_at: Shared<Option<JsDate>>,
    pub last_used_ip: Shared<Option<String>>,
}

struct Entry {
    token: Foreign<CachedApiToken>,
    stored_at: f64,
    ttl: f64,
}

#[component]
pub struct ApiTokenCacheRepository {
    ctx: Ctx,
    ttl: f64,
    cache: Mutex<LruCache<String, Entry>>,
}

#[component]
impl ApiTokenCacheRepository {
    pub fn new(ctx: Ctx) -> Result<Self> {
        let ttl = ApiEnv::new(&ctx).api_token_cache_ttl_ms();
        if ttl < 0.0 || ttl.fract() != 0.0 {
            return Err(Error::type_error("ttl must be a positive integer if specified"));
        }
        Ok(Self { ctx, ttl, cache: Mutex::new(LruCache::new(MAX_ENTRIES)) })
    }

    pub fn get(&self, token_hash: &str) -> Option<Foreign<CachedApiToken>> {
        let now = self.ctx.clock.monotonic();
        let mut cache = lock(&self.cache);
        let entry = cache.get(token_hash)?;
        if now - entry.stored_at > entry.ttl {
            cache.pop(token_hash);
            return None;
        }
        Some(entry.token.clone())
    }

    pub fn set(&self, token_hash: String, token: Foreign<CachedApiToken>) {
        let ttl = match token.expires_at {
            Some(expires_at) => self.ttl.min((expires_at.millis() - self.ctx.now().millis()) as f64),
            None => self.ttl,
        };
        if ttl > 0.0 {
            let stored_at = self.ctx.clock.monotonic();
            lock(&self.cache).put(token_hash, Entry { token, stored_at, ttl });
        }
    }

    pub fn delete(&self, token_hash: &str) {
        lock(&self.cache).pop(token_hash);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
