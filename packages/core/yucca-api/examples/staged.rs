//! `yucca-api` on a stage: `STAGE_HOSTS`, an object of origins, sends the requests for a host to a test, and with
//! `STAGE_CLOCK` the time stands still until a line on stdin gives the next one. Both are in milliseconds.

use std::collections::BTreeMap;
use std::process::ExitCode;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use component::{
    AbortSignal, Clock, Ctx, EnvSource, HttpClient, HttpRequest, HttpResponse, Interval, OpenResponse, Result,
};
use host::{NativeClock, NativeEnv};
use js_compat::{JsDate, JsObject, json_parse};
use tokio::sync::oneshot;
use yucca_api::app::Machine;
use yucca_api::commands::execute;

/// Only the timers of the cron jobs are longer. All others have to run while the time stands still.
const LONGEST_REAL_SLEEP: Duration = Duration::from_secs(10);

#[derive(Default)]
struct Timers {
    now: i64,
    started: u64,
    waiting: BTreeMap<(i64, u64), oneshot::Sender<()>>,
}

struct StagedClock {
    native: NativeClock,
    timers: Mutex<Timers>,
}

impl StagedClock {
    fn new(now: i64) -> Self {
        Self { native: NativeClock::default(), timers: Mutex::new(Timers { now, ..Timers::default() }) }
    }

    fn timers(&self) -> MutexGuard<'_, Timers> {
        self.timers.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set(&self, now: i64) {
        let mut timers = self.timers();
        timers.now = now;
        let later = timers.waiting.split_off(&(now + 1, 0));
        for (_, timer) in std::mem::replace(&mut timers.waiting, later) {
            let _ = timer.send(());
        }
    }

    fn follow_stdin(&self) {
        for line in std::io::stdin().lines().map_while(std::result::Result::ok) {
            if let Ok(now) = line.trim().parse() {
                self.set(now);
            }
        }
    }
}

#[async_trait]
impl Clock for StagedClock {
    fn now(&self) -> JsDate {
        JsDate(self.timers().now)
    }

    fn monotonic(&self) -> f64 {
        self.native.monotonic()
    }

    async fn sleep(&self, duration: Duration) {
        if duration <= LONGEST_REAL_SLEEP {
            return self.native.sleep(duration).await;
        }
        let (timer, due) = oneshot::channel();
        {
            let mut timers = self.timers();
            let key = (timers.now + duration.as_millis() as i64, timers.started);
            timers.started += 1;
            timers.waiting.insert(key, timer);
        }
        let _ = due.await;
    }

    fn interval(&self, period: Duration) -> Box<dyn Interval> {
        self.native.interval(period)
    }

    fn timeout_signal(&self, duration: Duration) -> AbortSignal {
        self.native.timeout_signal(duration)
    }
}

struct StagedHttp {
    native: Arc<dyn HttpClient>,
    hosts: JsObject,
}

impl StagedHttp {
    fn redirect(&self, request: HttpRequest) -> HttpRequest {
        let staged = self.hosts.iter().find_map(|(origin, stage)| {
            let rest = request.url.strip_prefix(origin)?;
            Some(format!("{}{rest}", stage.as_str()?))
        });
        match staged {
            Some(url) => HttpRequest { url, ..request },
            None => request,
        }
    }
}

#[async_trait]
impl HttpClient for StagedHttp {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse> {
        self.native.send(self.redirect(request)).await
    }

    async fn open(&self, request: HttpRequest) -> Result<OpenResponse> {
        self.native.open(self.redirect(request)).await
    }
}

fn setting(name: &str) -> Option<String> {
    NativeEnv.get(name).as_str().map(str::to_owned)
}

#[expect(clippy::disallowed_methods, reason = "a runtime would wait for the end of stdin before it stops")]
fn staged_clock() -> Option<Arc<dyn Clock>> {
    let now = setting("STAGE_CLOCK")?.parse().expect("STAGE_CLOCK is a time in milliseconds");
    let clock = Arc::new(StagedClock::new(now));
    let followed = clock.clone();
    std::thread::spawn(move || followed.follow_stdin());
    Some(clock)
}

fn staged_hosts() -> JsObject {
    let Some(hosts) = setting("STAGE_HOSTS") else { return JsObject::new() };
    let hosts = json_parse(&hosts).expect("STAGE_HOSTS is JSON");
    hosts.as_object().expect("STAGE_HOSTS is an object").clone()
}

/// One thread, so that the jobs which are due at the same time start in their order.
#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let machine = Machine {
        env: Arc::new(NativeEnv),
        ctx: Box::new(|log, metrics| {
            let ctx = host::ctx(log, metrics);
            let http = Arc::new(StagedHttp { native: ctx.http.clone(), hosts: staged_hosts() });
            Ctx { clock: staged_clock().unwrap_or_else(|| ctx.clock.clone()), http, ..ctx }
        }),
    };
    execute(std::env::args().skip(1), machine).await
}
