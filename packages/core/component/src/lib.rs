extern crate self as component;

#[cfg(feature = "bridge")]
pub mod bridge;
mod callback;
mod ctx;
mod error;
mod handle;
pub mod model;
mod signal;
mod values;

pub use callback::{AsyncIter, BoxFuture, Callback, SyncCallback, Yielder};
pub use component_macros::{Model, Row, component, js_function};
pub use ctx::{
    ChildProcess, Clock, Ctx, EnvSource, Fields, HttpClient, HttpRequest, HttpResponse, Interval, Level, LogSink,
    MetricKind, Metrics, OpenResponse, Os, ProcessCommand, ProcessEvent, Processes, Random, Stdio, Tasks,
};
pub use error::{Error, ForeignRef, HttpBody, Result};
pub use handle::Handle;
pub use js_compat;
pub use model::{FromJs, ToJs};
pub use signal::AbortSignal;
pub use values::{Foreign, JsMap, JsSet, JsUrl, Maybe, Rest};

#[cfg(not(feature = "bridge"))]
#[macro_export]
macro_rules! foreign_type {
    ($kind:ty) => {};
}
