//! The seams of `Ctx` on a real machine, which behave as Node does.

mod clock;
mod http;
pub mod net;
mod processes;
mod system;
mod system_error;

use std::sync::Arc;

use component::{Ctx, LogSink, Metrics};

pub use self::clock::NativeClock;
pub use self::http::NativeHttp;
pub use self::processes::NativeProcesses;
pub use self::system::{NativeEnv, NativeOs, NativeRandom, NativeTasks};
pub use self::system_error::stream_error;

pub fn ctx(log: Arc<dyn LogSink>, metrics: Arc<dyn Metrics>) -> Ctx {
    Ctx {
        clock: Arc::new(NativeClock::default()),
        env: Arc::new(NativeEnv),
        http: Arc::new(NativeHttp::new()),
        log,
        metrics,
        os: Arc::new(NativeOs),
        random: Arc::new(NativeRandom),
        tasks: Arc::new(NativeTasks),
        processes: Arc::new(NativeProcesses),
    }
}
