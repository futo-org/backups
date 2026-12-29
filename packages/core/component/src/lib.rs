extern crate self as component;

#[cfg(feature = "bridge")]
pub mod bridge;
mod callback;
mod cron;
mod ctx;
mod error;
mod handle;
pub mod model;
mod signal;
mod values;

pub use callback::{AsyncIter, BoxFuture, Callback, Promise, SyncCallback, Yielder};
pub use component_macros::{Model, Row, component, js_function};
pub use cron::{CronJob, CronReporter};
pub use ctx::{
    ChildProcess, Clock, Ctx, EnvSource, Fields, HttpClient, HttpRequest, HttpResponse, Interval, Level, LogSink,
    MetricKind, Metrics, OpenResponse, Os, ProcessCommand, ProcessEvent, Processes, Random, Stdio, Tasks,
};
pub use error::{Error, ForeignRef, HttpBody, Result};
pub use handle::Handle;
pub use js_compat;
pub use model::{FromJs, ToJs};
pub use signal::AbortSignal;
pub use values::{Foreign, JsMap, JsSet, JsUrl, LogValue, Maybe, Rest};

/// Whether the values of this call go to the specs of the original, which see JavaScript objects.
pub fn is_bridged() -> bool {
    #[cfg(feature = "bridge")]
    return bridge::active();
    #[cfg(not(feature = "bridge"))]
    false
}

#[cfg(not(feature = "bridge"))]
#[macro_export]
macro_rules! foreign_type {
    ($kind:ty) => {};
}
