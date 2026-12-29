use std::sync::Arc;
use std::time::Duration;

use js_compat::Zone;
use js_compat::cron::CronTime;

use crate::{AbortSignal, Callback, Ctx, Error, Maybe, Model, Result};

/// How late a job may still run, as the `cron` package has it.
const THRESHOLD_MS: i64 = 250;

#[derive(Clone, Debug, Model)]
#[model(bridge)]
pub struct CronJob {
    pub cron_time: String,
    pub time_zone: Maybe<String>,
    pub on_tick: Callback<(), ()>,
}

pub trait CronReporter: Send + Sync {
    fn failed(&self, error: &Error);
    fn missed(&self, message: &str);
}

impl CronJob {
    pub const EVERY_30_SECONDS: &'static str = "*/30 * * * * *";
    pub const EVERY_5_MINUTES: &'static str = "0 */5 * * * *";
    pub const EVERY_10_MINUTES: &'static str = "0 */10 * * * *";
    pub const EVERY_HOUR: &'static str = "0 0-23/1 * * *";

    pub fn new<C, F>(cron_time: &str, component: &C, run: impl Fn(C) -> F + Send + Sync + 'static) -> Self
    where
        C: Clone + Send + Sync + 'static,
        F: Future<Output = Result<()>> + Send + 'static,
    {
        let component = component.clone();
        let on_tick = Callback::new(move |()| run(component.clone()));
        Self { cron_time: cron_time.into(), time_zone: Maybe::Absent, on_tick }
    }

    pub fn in_zone(self, time_zone: &str) -> Self {
        Self { time_zone: Maybe::Value(time_zone.into()), ..self }
    }

    /// Runs the job at every tick until `stop` is aborted, even when the one before has not finished.
    pub fn start(self, ctx: &Ctx, reporter: Arc<dyn CronReporter>, stop: AbortSignal) -> Result<()> {
        let invalid = |message| Error::new("CronError", message);
        let system = ctx.os.time_zone();
        let zone = Zone::parse(self.time_zone.as_ref().value().unwrap_or(&system))
            .ok_or_else(|| invalid("Invalid timezone.".into()))?;
        let time = CronTime::parse(&self.cron_time).map_err(|error| invalid(error.to_string()))?;
        let schedule = Schedule { time, zone, on_tick: self.on_tick, reporter, ctx: ctx.clone() };
        ctx.spawn(async move {
            let _ = stop.race(schedule.run()).await;
        });
        Ok(())
    }
}

struct Schedule {
    time: CronTime,
    zone: Zone,
    on_tick: Callback<(), ()>,
    reporter: Arc<dyn CronReporter>,
    ctx: Ctx,
}

impl Schedule {
    async fn run(&self) -> Result<()> {
        let mut delay = self.next_delay()?;
        loop {
            self.wait(delay).await?;
            delay = self.next_delay()?;
            self.tick();
        }
    }

    fn tick(&self) {
        let (tick, reporter) = (self.on_tick.call(()), self.reporter.clone());
        self.ctx.spawn(async move {
            if let Err(error) = tick.await {
                reporter.failed(&error);
            }
        });
    }

    fn delay(&self) -> Result<i64> {
        let now = self.ctx.now();
        let next = self.time.next_date_from(now, &self.zone, now);
        let next = next.map_err(|error| Error::new("CronError", error.to_string()))?;
        Ok(next.millis() - self.ctx.now().millis())
    }

    fn next_delay(&self) -> Result<i64> {
        let delay = self.delay()?;
        if delay >= 0 {
            return Ok(delay);
        }
        let late = -delay;
        let missed = format!(
            "[Cron] Missed execution deadline by {late}ms for job with cron expression '{}'",
            self.time.source()
        );
        if late <= THRESHOLD_MS {
            self.reporter.missed(&format!("{missed}. Executing immediately."));
            self.tick();
        } else {
            self.reporter.missed(&format!("{missed}. Skipping execution as it exceeds threshold ({THRESHOLD_MS}ms)."));
        }
        self.delay()
    }

    /// A clock that was set back makes the job wait again.
    async fn wait(&self, delay: i64) -> Result<()> {
        let mut delay = delay;
        loop {
            let started = self.ctx.now().millis();
            self.ctx.clock.sleep(Duration::from_millis(delay.max(1).unsigned_abs())).await;
            let early = started + delay - self.ctx.now().millis();
            if early <= 0 {
                return Ok(());
            }
            delay = self.delay()?.min(early);
        }
    }
}
