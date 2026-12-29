use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use component::{AbortSignal, Clock, Error, Interval};
use js_compat::JsDate;
use tokio::time::{Instant, MissedTickBehavior, interval_at, sleep};

pub struct NativeClock {
    started: Instant,
}

impl Default for NativeClock {
    fn default() -> Self {
        Self { started: Instant::now() }
    }
}

const LONGEST_MS: u128 = i32::MAX as u128;

/// What the timers of Node make of a delay: whole milliseconds, at least one, and one if there are too many.
fn delay(duration: Duration) -> Duration {
    match duration.as_millis() {
        millis @ 1..=LONGEST_MS => Duration::from_millis(millis as u64),
        _ => Duration::from_millis(1),
    }
}

#[async_trait]
impl Clock for NativeClock {
    fn now(&self) -> JsDate {
        let millis = match SystemTime::now().duration_since(UNIX_EPOCH) {
            Ok(since) => since.as_millis() as i64,
            Err(before) => -(before.duration().as_millis() as i64),
        };
        JsDate(millis)
    }

    fn monotonic(&self) -> f64 {
        self.started.elapsed().as_secs_f64() * 1000.0
    }

    async fn sleep(&self, duration: Duration) {
        sleep(delay(duration)).await;
    }

    fn interval(&self, period: Duration) -> Box<dyn Interval> {
        let period = delay(period);
        let mut ticks = interval_at(Instant::now() + period, period);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        Box::new(NativeInterval(ticks))
    }

    fn timeout_signal(&self, duration: Duration) -> AbortSignal {
        let signal = AbortSignal::new();
        let timed_out = signal.clone();
        tokio::spawn(async move {
            sleep(delay(duration)).await;
            timed_out.abort(Error::timed_out());
        });
        signal
    }
}

struct NativeInterval(tokio::time::Interval);

#[async_trait]
impl Interval for NativeInterval {
    async fn tick(&mut self) {
        self.0.tick().await;
    }
}
