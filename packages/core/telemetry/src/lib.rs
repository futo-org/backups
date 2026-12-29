mod diag;
mod env;
mod errors;
mod exception_filter;
mod inspect;
mod interceptor;
mod local_time;
mod logger;
mod logger_repository;
mod metric_service;
mod metrics;
mod nest;
mod otlp;
mod output;
mod pretty;
mod resource;
mod sdk;
mod wide_context;

pub use env::{EnvError, NodeEnv, OtelEnv};
pub use errors::{error_fields, error_value};
pub use exception_filter::LoggingExceptionFilter;
pub use interceptor::{InterceptedRequest, LoggingInterceptor, WideRequest};
pub use logger::Logger;
pub use logger_repository::LoggerRepository;
pub use metric_service::{Counter, Gauge, MetricOptions, MetricService};
pub use metrics::{Instrument, MetricRegistry};
pub use nest::{NestLogger, inspect_error};
pub use output::{Output, StdOutput};
pub use resource::hostname;
pub use sdk::{StartError, Telemetry};
pub use wide_context::WideContextRepository;

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
}
