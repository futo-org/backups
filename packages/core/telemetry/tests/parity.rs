mod support;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use component::{Ctx, Level};
use js_compat::{JsObject, JsValue};
use support::capture::CaptureServer;
use support::context::{MapEnv, Recorder, context};
use support::decode::{Decoded, decode, decode_optional};
use support::normalise::normalise;
use support::wire::{Style, render_requests};
use support::{array, assert_lines, fixture, flag, number, strings, text};
use telemetry::{
    LoggingExceptionFilter, LoggingInterceptor, NestLogger, OtelEnv, Telemetry, WideContextRepository, WideRequest,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn level(name: &str) -> Level {
    match name {
        "verbose" => Level::Trace,
        "debug" => Level::Debug,
        "info" | "log" => Level::Info,
        "warn" => Level::Warn,
        "error" => Level::Error,
        "fatal" => Level::Fatal,
        other => panic!("unknown level {other}"),
    }
}

struct Player<'a> {
    telemetry: &'a Telemetry,
    ctx: Ctx,
}

impl Player<'_> {
    async fn play(&self, step: &JsValue) {
        match text(step, "op").unwrap() {
            "log" => self.log(step),
            "sleep" => sleep(number(step, "ms")).await,
            "flush" => self.telemetry.flush_metrics().await,
            "burst" => self.burst(step),
            "logs" => self.log_burst(step),
            "request" => self.request(step).await,
            "rejection" => self.rejection(step),
            instrument => self.measure(instrument, step),
        }
    }

    fn log(&self, step: &JsValue) {
        let level = level(text(step, "level").unwrap());
        let logger = self.telemetry.logger();
        match array(step, "args") {
            [JsValue::String(message)] => logger.write(level, JsObject::new(), Some(message)),
            [fields] => logger.write(level, decode(fields).into_fields(), None),
            [fields, message] => logger.write(level, decode(fields).into_fields(), message.as_str()),
            other => panic!("unexpected arguments {other:?}"),
        }
    }

    fn measure(&self, instrument: &str, step: &JsValue) {
        let metrics = self.telemetry.metrics();
        let (name, description) = (text(step, "name").unwrap(), text(step, "description"));
        let instrument = match instrument {
            "counter" => metrics.get_counter(name, description),
            "gauge" => metrics.get_gauge(name, description),
            "histogram" => metrics.get_histogram(name, description),
            other => panic!("unknown step {other}"),
        };
        let attributes = decode_optional(step.get("attributes"));
        instrument.record(number(step, "value").unwrap(), attributes.as_object().unwrap_or(&JsObject::new()));
    }

    fn burst(&self, step: &JsValue) {
        let gauge = self.telemetry.metrics().get_gauge(text(step, "name").unwrap(), None);
        for index in number(step, "from").unwrap() as u32..number(step, "to").unwrap() as u32 {
            gauge.record(f64::from(index), &JsObject::new().with("index", index));
        }
    }

    fn log_burst(&self, step: &JsValue) {
        let logger = self.telemetry.logger();
        for index in 0..number(step, "count").unwrap() as u32 {
            logger.write(Level::Info, JsObject::new().with("index", index), Some("burst"));
        }
    }

    async fn request(&self, step: &JsValue) {
        let interceptor =
            LoggingInterceptor::new(self.ctx.clone(), wide_context(step.get("context")), self.telemetry.env());
        let handler = format!("{}.{}", text(step, "handler").unwrap(), text(step, "method").unwrap());
        let mut intercepted = interceptor.intercept(&wide_request(step.get("request").unwrap()), &handler);
        sleep(number(step, "delay")).await;
        let status = number(step, "statusCode").unwrap() as u16;
        let emissions = number(step, "emissions").unwrap_or(1.0) as usize;
        for _ in 1..emissions {
            intercepted.next(status);
        }
        if let Some(error) = step.get("error") {
            return intercepted.error(&decode(error).into_error());
        }
        if emissions > 0 {
            intercepted.complete(status);
        }
    }

    fn rejection(&self, step: &JsValue) {
        let filter = LoggingExceptionFilter::new(self.ctx.clone(), wide_context(step.get("context")));
        let request = step.get("request").unwrap();
        let route = request.get("route").and_then(|route| text(route, "path"));
        filter.log_rejection(&decode(step.get("error").unwrap()).into_error(), &wide_request(request), route);
    }
}

async fn sleep(milliseconds: Option<f64>) {
    if let Some(milliseconds) = milliseconds {
        tokio::time::sleep(Duration::from_millis(milliseconds as u64)).await;
    }
}

fn wide_context(calls: Option<&JsValue>) -> WideContextRepository {
    let context = WideContextRepository::new();
    for call in calls.and_then(JsValue::as_array).unwrap_or_default() {
        let parameters = call.as_array().unwrap();
        let value = decode(parameters.last().unwrap()).into_value();
        match (parameters[0].as_str().unwrap(), value) {
            ("addContext", value) => context.add_context(parameters[1].as_str().unwrap(), value),
            ("assignContext", JsValue::Object(object)) => context.assign_context(object),
            ("setErrorCause", value) => context.set_error_cause(value),
            (method, _) => panic!("unknown context method {method}"),
        }
    }
    context
}

fn wide_request(request: &JsValue) -> WideRequest<'_> {
    let header = |name: &str| request.get("headers").and_then(|headers| text(headers, name));
    WideRequest {
        method: text(request, "method").unwrap(),
        path: text(request, "path").unwrap(),
        request_id: header("x-request-id"),
        sdk_version: header("x-sdk-version"),
        host_app: header("x-host-app"),
        host_version: header("x-host-version"),
    }
}

fn environment(scenario: &JsValue, origin: &str) -> MapEnv {
    let entries = scenario.get("env").and_then(JsValue::as_object).unwrap().iter();
    MapEnv(entries.map(|(name, value)| (name, value.as_str().unwrap().replace("{origin}", origin))).collect())
}

async fn replay(name: &str) {
    let scenario = fixture(name);
    let server = CaptureServer::start(scenario.get("responses")).await;
    let env = environment(&scenario, &server.origin);
    let recorder = Arc::new(Recorder::default());
    let telemetry = Telemetry::start_with_output(&env, recorder.clone()).unwrap();
    let player = Player { telemetry: &telemetry, ctx: context(env, &telemetry) };
    for step in array(&scenario, "steps") {
        player.play(step).await;
    }
    telemetry.shutdown().await;

    let style = Style { timing: flag(&scenario, "timing"), summary: flag(&scenario, "summary") };
    let requests = server.finish();
    let expected = scenario.get("expected").unwrap();
    let (stdout, stderr) = recorder.texts();
    let mut stdout = normalise(&stdout);
    if style.summary {
        stdout = stdout.split_off(stdout.len().saturating_sub(25));
    }
    assert_lines(&format!("{name} stdout"), &stdout, &strings(array(expected, "stdout")));
    assert_lines(&format!("{name} stderr"), &normalise(&stderr), &strings(array(expected, "stderr")));
    for signal in ["logs", "metrics"] {
        let actual = render_requests(&requests, signal, style);
        let expected = array(expected, signal);
        for (index, (actual, expected)) in actual.iter().zip(expected).enumerate() {
            assert_lines(&format!("{name} {signal} request {index}"), actual, &strings(expected.as_array().unwrap()));
        }
        assert_eq!(actual.len(), expected.len(), "{name}: number of {signal} requests");
    }
}

macro_rules! scenarios {
    ($($test:ident => $name:literal;)*) => {
        $(
            #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
            async fn $test() {
                replay($name).await;
            }
        )*

        #[test]
        fn every_scenario_is_replayed() {
            let mut known = vec!["environments", "log-burst", "nest", "time-zones", $($name),*];
            known.sort_unstable();
            let directory = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
            let mut present: Vec<_> = std::fs::read_dir(directory)
                .unwrap()
                .map(|entry| entry.unwrap().path().file_stem().unwrap().to_string_lossy().into_owned())
                .collect();
            present.sort_unstable();
            assert_eq!(present, known);
        }
    };
}

scenarios! {
    logger_production => "logger-production";
    logger_development => "logger-development";
    logger_development_color => "logger-development-color";
    requests_production => "requests-production";
    requests_development => "requests-development";
    requests_unsampled => "requests-unsampled";
    requests_unsampled_development => "requests-unsampled-development";
    metrics => "metrics";
    metrics_random => "metrics-random";
    metrics_timing => "metrics-timing";
    metrics_interval => "metrics-interval";
    metrics_overflow => "metrics-overflow";
    random_production => "random-production";
    random_development => "random-development";
    disabled => "disabled";
    attribute_count => "attribute-count";
    attribute_limits => "attribute-limits";
    attribute_zero_limits => "attribute-zero-limits";
    driver_errors_production => "driver-errors-production";
    driver_errors_development => "driver-errors-development";
    reserved_production => "reserved-production";
    reserved_development => "reserved-development";
    batch_size => "batch-size";
    batch_delay => "batch-delay";
    headers => "headers";
    gzip => "gzip";
    resource => "resource";
    resource_invalid => "resource-invalid";
    resource_detectors => "resource-detectors";
    resource_none => "resource-none";
    retry_status => "retry-status";
    retry_exhausted => "retry-exhausted";
    retry_reset => "retry-reset";
    retry_too_late => "retry-too-late";
    no_retry => "no-retry";
    status_299 => "status-299";
    no_retry_development => "no-retry-development";
    concurrency_limit => "concurrency-limit";
    timeout => "timeout";
}

#[tokio::test]
async fn a_burst_without_yielding_keeps_as_many_records() {
    replay("log-burst").await;
}

#[tokio::test]
async fn an_accepted_batch_is_not_sent_again_when_the_body_is_cut_short() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/logs", listener.local_addr().unwrap());
    let accepted = Arc::new(AtomicUsize::new(0));
    let counter = accepted.clone();
    let server = tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            counter.fetch_add(1, Ordering::SeqCst);
            let _ = stream.read(&mut [0; 65_536]).await;
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nabc").await;
        }
    });
    let env = MapEnv(JsObject::new().with("NODE_ENV", "production").with("OTEL_LOGGING", url));
    let telemetry = Telemetry::start_with_output(&env, Arc::new(Recorder::default())).unwrap();
    telemetry.logger().write(Level::Info, JsObject::new(), Some("once"));
    telemetry.shutdown().await;
    server.abort();
    assert_eq!(accepted.load(Ordering::SeqCst), 1);
}

#[test]
fn console_lines_use_the_time_zone_of_the_environment() {
    const DAY: i64 = 24 * 60;
    let clock = regex::Regex::new(r", (\d+):(\d\d):\d\d ([AP])M").unwrap();
    for case in fixture("time-zones").as_array().unwrap() {
        let recorder = Arc::new(Recorder::default());
        let env = environment(case, "");
        NestLogger::new(&env, recorder.clone()).write(Level::Info, None, "now");
        let elapsed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap();
        let utc = i64::try_from(elapsed.as_secs() / 60).unwrap() % DAY;
        let (line, _) = recorder.texts();
        let (_, [hours, minutes, half]) = clock.captures(&line).unwrap().extract();
        let hours = hours.parse::<i64>().unwrap() % 12 + if half == "P" { 12 } else { 0 };
        let local = hours * 60 + minutes.parse::<i64>().unwrap();
        let expected = utc + number(case, "minutes").unwrap() as i64;
        let lag = (expected - local).rem_euclid(DAY);
        assert!(lag <= 1, "{:?}: {line} is {lag} minutes away", env.0);
    }
}

#[tokio::test]
async fn environment_is_validated_like_the_original() {
    let cases = fixture("environments");
    for case in cases.as_array().unwrap() {
        let env = environment(case, "");
        let expected = case.get("expected").unwrap();
        let started = Telemetry::start_with_output(&env, Arc::new(Recorder::default()));
        match (started, text(expected, "error")) {
            (Err(error), Some(expected)) => assert_eq!(error.to_string(), expected, "{:?}", env.0),
            (Ok(telemetry), None) => {
                assert_eq!(&env_value(telemetry.env()), expected.get("env").unwrap(), "{:?}", env.0)
            }
            (Ok(_), Some(expected)) => panic!("{:?} should fail with {expected}", env.0),
            (Err(error), None) => panic!("{:?} should start: {error}", env.0),
        }
    }
}

fn env_value(env: &OtelEnv) -> JsValue {
    JsObject::new()
        .with("NODE_ENV", format!("{:?}", env.node_env).to_lowercase())
        .with("OTEL_DEBUG", env.debug)
        .with("OTEL_SAMPLE_RATE", env.sample_rate)
        .with("OTEL_METRICS_EXPORT_INTERVAL", env.metrics_export_interval)
        .with("OTEL_METRICS", env.metrics.as_str())
        .with("OTEL_TRACING", env.tracing.as_str())
        .with("OTEL_LOGGING", env.logging.as_str())
        .into()
}

#[test]
fn nest_console_lines_match() {
    let scenarios = fixture("nest");
    for (index, scenario) in scenarios.as_array().unwrap().iter().enumerate() {
        let recorder = Arc::new(Recorder::default());
        let logger = NestLogger::new(&environment(scenario, ""), recorder.clone());
        for call in array(scenario, "calls") {
            let (level, context) = (level(text(call, "level").unwrap()), text(call, "context"));
            match decode(call.get("message").unwrap()) {
                Decoded::Error(error) => logger.exception(context, &error),
                Decoded::Value(message) => {
                    let message = message.as_str().unwrap().to_owned();
                    match decode_optional(call.get("params")) {
                        JsValue::Object(params) => {
                            component::LogSink::log(&logger, level, context, &message, params);
                        }
                        _ => logger.write(level, context, &message),
                    }
                }
            }
        }
        let (stdout, stderr) = recorder.texts();
        let expected = scenario.get("expected").unwrap();
        assert_lines(&format!("nest {index} stdout"), &normalise(&stdout), &strings(array(expected, "stdout")));
        assert_lines(&format!("nest {index} stderr"), &normalise(&stderr), &strings(array(expected, "stderr")));
    }
}
