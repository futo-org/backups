use std::sync::{Mutex, MutexGuard, PoisonError};

use component::{LogValue, component};
use js_compat::{JsObject, JsValue};

use crate::errors::error_value;

tokio::task_local! {
    static CURRENT: WideContextRepository;
}

#[component]
pub struct WideContextRepository {
    context: Mutex<JsObject>,
}

impl Default for WideContextRepository {
    fn default() -> Self {
        Self::new()
    }
}

#[component]
impl WideContextRepository {
    pub fn new() -> Self {
        Self { context: Mutex::default() }
    }

    #[js(skip)]
    pub fn current() -> Option<Self> {
        CURRENT.try_with(Clone::clone).ok()
    }

    #[js(skip)]
    pub async fn scope<T>(&self, work: impl Future<Output = T>) -> T {
        CURRENT.scope(self.clone(), work).await
    }

    pub fn add_context(&self, key: &str, object: JsValue) {
        self.lock().insert(key, object);
    }

    pub fn assign_context(&self, object: JsObject) {
        self.lock().extend(object);
    }

    pub fn set_error_cause(&self, cause: LogValue) {
        let cause = match cause {
            LogValue::Error(error) => error_value(&error),
            LogValue::Value(value) => value,
        };
        self.lock().insert("error.cause", cause);
    }

    #[js(skip)]
    pub fn apply_context(&self, event: &mut JsObject) {
        event.extend(self.lock().clone());
    }

    fn lock(&self) -> MutexGuard<'_, JsObject> {
        self.context.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
