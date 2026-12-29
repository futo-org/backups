use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use component::EnvSource;
use tokio::task::JoinHandle;
use tokio::time::{Instant, MissedTickBehavior, interval_at, timeout};

use crate::diag::Diag;
use crate::otlp::exporter::{ExportError, OtlpExporter};
use crate::otlp::logs::{Limits, LogProcessor};
use crate::pretty::Pretty;
use crate::{EnvError, Logger, MetricRegistry, OtelEnv, Output, StdOutput, env, hostname, resource};

const DEFAULT_EXPORT_TIMEOUT_MS: f64 = 30_000.0;
const MAX_TIMER_MS: f64 = 2_147_483_647.0;

#[derive(Clone, Debug, PartialEq)]
pub enum StartError {
    Env(EnvError),
    Configuration(String),
}

impl fmt::Display for StartError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Env(error) => write!(formatter, "ZodError: {error}"),
            Self::Configuration(message) => write!(formatter, "Error: {message}"),
        }
    }
}

impl std::error::Error for StartError {}

pub struct Telemetry {
    env: OtelEnv,
    logger: Arc<Logger>,
    metrics: Arc<MetricRegistry>,
    output: Arc<dyn Output>,
    pipeline: Option<Pipeline>,
}

struct Pipeline {
    logs: Arc<LogProcessor>,
    metrics: Arc<MetricReader>,
    timer: Mutex<Option<JoinHandle<()>>>,
}

impl Telemetry {
    pub fn start(source: &dyn EnvSource) -> Result<Self, StartError> {
        Self::start_with_output(source, Arc::new(StdOutput))
    }

    pub fn start_with_output(source: &dyn EnvSource, output: Arc<dyn Output>) -> Result<Self, StartError> {
        let env = OtelEnv::parse(source).map_err(StartError::Env)?;
        let diag = Diag::from_env(&env, source, output.clone());
        let disabled = env::boolean(source, "OTEL_SDK_DISABLED");
        let metrics = Arc::new(MetricRegistry::new(disabled));
        let exporters = Exporters::configure(&env, source, &diag).map_err(StartError::Configuration)?;
        let pipeline = (!disabled).then(|| exporters.start(&env, source, metrics.clone(), diag));
        let pretty = env.is_development().then(|| Pretty::from_env(source));
        let logs = pipeline.as_ref().map(|pipeline| pipeline.logs.clone());
        let logger = Arc::new(Logger::new(&hostname(), pretty, output.clone(), logs));
        Ok(Self { env, logger, metrics, output, pipeline })
    }

    pub fn env(&self) -> &OtelEnv {
        &self.env
    }

    pub fn logger(&self) -> Arc<Logger> {
        self.logger.clone()
    }

    pub fn metrics(&self) -> Arc<MetricRegistry> {
        self.metrics.clone()
    }

    pub async fn flush_metrics(&self) {
        if let Some(pipeline) = &self.pipeline {
            pipeline.metrics.flush().await;
        }
    }

    pub async fn shutdown(&self) {
        if let Some(pipeline) = &self.pipeline {
            pipeline.shutdown().await;
        }
        self.output.stdout("SDK shut down successfully\n");
    }
}

struct Exporters {
    metrics: Arc<OtlpExporter>,
    logs: Arc<OtlpExporter>,
}

impl Exporters {
    fn configure(env: &OtelEnv, source: &dyn EnvSource, diag: &Diag) -> Result<Self, String> {
        let exporter = |url: &str, signal: &str| OtlpExporter::new(url, signal, source, diag.clone());
        let metrics = exporter(&env.metrics, "METRICS")?;
        if env.metrics_export_interval <= 0.0 {
            return Err("exportIntervalMillis must be greater than 0".to_owned());
        }
        exporter(&env.tracing, "TRACES")?;
        Ok(Self { metrics, logs: exporter(&env.logging, "LOGS")? })
    }

    fn start(self, env: &OtelEnv, source: &dyn EnvSource, service: Arc<MetricRegistry>, diag: Diag) -> Pipeline {
        let resource: Arc<[u8]> = resource::encode(source).into();
        let limits = Limits::from_env(source);
        let logs = LogProcessor::start(self.logs, resource.clone(), limits, diag.clone(), !env.is_development());
        let interval = env.metrics_export_interval;
        let reader = Arc::new(MetricReader {
            service,
            exporter: self.metrics,
            resource,
            timeout_ms: interval.min(DEFAULT_EXPORT_TIMEOUT_MS),
            diag,
        });
        let timer = Mutex::new(Some(tokio::spawn(reader.clone().run_every(timer_delay(interval)))));
        Pipeline { logs, metrics: reader, timer }
    }
}

impl Pipeline {
    async fn shutdown(&self) {
        let timer = self.timer.lock().unwrap_or_else(PoisonError::into_inner).take();
        let Some(timer) = timer else { return };
        timer.abort();
        tokio::join!(self.logs.shutdown(), self.metrics.flush());
    }
}

struct MetricReader {
    service: Arc<MetricRegistry>,
    exporter: Arc<OtlpExporter>,
    resource: Arc<[u8]>,
    timeout_ms: f64,
    diag: Diag,
}

impl MetricReader {
    async fn run_every(self: Arc<Self>, period: Duration) {
        let mut ticks = interval_at(Instant::now() + period, period);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            let reader = self.clone();
            tokio::spawn(async move { reader.export_once().await });
        }
    }

    async fn export_once(&self) {
        let Some(body) = self.service.collect(&self.resource) else { return };
        let export = tokio::spawn(self.exporter.begin(body.into()));
        match timeout(Duration::from_secs_f64(self.timeout_ms / 1000.0), export).await {
            Ok(Ok(Err(error))) => {
                let message = format!("PeriodicExportingMetricReader: metrics export failed (error {error})");
                self.diag.exception(&ExportError::new(message));
            }
            Ok(_) => {}
            Err(_) => {
                self.diag.error(&format!("Export took longer than {} milliseconds and timed out.", self.timeout_ms))
            }
        }
    }

    async fn flush(&self) {
        self.export_once().await;
        self.exporter.wait_idle().await;
    }
}

fn timer_delay(milliseconds: f64) -> Duration {
    let in_range = (1.0..=MAX_TIMER_MS).contains(&milliseconds);
    Duration::from_millis(if in_range { milliseconds as u64 } else { 1 })
}
