use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use js_compat::{JsObject, JsValue};

tokio::task_local! {
    static CURRENT: WideContextRepository;
}

#[derive(Clone, Debug, Default)]
pub struct WideContextRepository {
    context: Arc<Mutex<JsObject>>,
}

impl WideContextRepository {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn current() -> Option<Self> {
        CURRENT.try_with(Clone::clone).ok()
    }

    pub async fn scope<T>(&self, work: impl Future<Output = T>) -> T {
        CURRENT.scope(self.clone(), work).await
    }

    pub fn add_context(&self, key: &str, object: impl Into<JsValue>) {
        self.lock().insert(key, object);
    }

    pub fn assign_context(&self, object: JsObject) {
        self.lock().extend(object);
    }

    pub fn set_error_cause(&self, cause: impl Into<JsValue>) {
        self.add_context("error.cause", cause);
    }

    pub fn apply_context(&self, event: &mut JsObject) {
        event.extend(self.lock().clone());
    }

    fn lock(&self) -> MutexGuard<'_, JsObject> {
        self.context.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
