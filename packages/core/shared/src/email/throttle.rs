use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use component::{AbortSignal, Ctx, Error, Result};

#[derive(Debug, Default)]
pub struct RequestThrottle {
    next_request_at: Mutex<f64>,
}

impl RequestThrottle {
    fn reserve(&self, now: f64, interval: f64) -> f64 {
        let mut next = self.next_request_at.lock().unwrap_or_else(PoisonError::into_inner);
        let slot = next.max(now);
        *next = slot + interval;
        slot
    }

    pub(super) async fn wait(&self, ctx: &Ctx, interval: f64, signal: Option<&AbortSignal>) -> Result<()> {
        if let Some(signal) = signal {
            signal.throw_if_aborted()?;
        }
        let now = ctx.now().millis() as f64;
        let slot = self.reserve(now, interval);
        if slot > now { sleep(ctx, slot - now, signal).await } else { Ok(()) }
    }
}

fn timer_duration(milliseconds: f64) -> Duration {
    const LONGEST_TIMEOUT: f64 = 2_147_483_647.0;
    let milliseconds = if (1.0..=LONGEST_TIMEOUT).contains(&milliseconds) { milliseconds } else { 1.0 };
    Duration::from_millis(milliseconds as u64)
}

pub(super) async fn sleep(ctx: &Ctx, milliseconds: f64, signal: Option<&AbortSignal>) -> Result<()> {
    let elapsed = ctx.clock.sleep(timer_duration(milliseconds));
    let Some(signal) = signal else {
        elapsed.await;
        return Ok(());
    };
    tokio::select! {
        biased;
        () = signal.cancelled() => Err(sleep_aborted(signal)),
        () = elapsed => Ok(()),
    }
}

fn sleep_aborted(signal: &AbortSignal) -> Error {
    let error = Error::new("AbortError", "The operation was aborted").with_code("ABORT_ERR");
    signal.reason().into_iter().fold(error, Error::with_cause)
}
