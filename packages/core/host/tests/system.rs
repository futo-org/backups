//! Compares what the system says of itself with what it tells Node.

use std::process::Command;
use std::time::Duration;

use component::{Clock, EnvSource, Os};
use host::{NativeClock, NativeEnv, NativeOs};
use js_compat::JsValue;

const SCRIPT: &str = "const os = require('node:os');
console.log([Intl.DateTimeFormat().resolvedOptions().timeZone, os.availableParallelism(), os.hostname(), process.env.PATH].join('\\n'))";

#[test]
fn the_system_is_the_one_node_sees() {
    let output = Command::new("node").args(["-e", SCRIPT]).output().unwrap();
    let expected = String::from_utf8(output.stdout).unwrap();
    let path = NativeEnv.get("PATH").as_str().unwrap().to_owned();
    let actual = [NativeOs.time_zone(), NativeOs.available_parallelism().to_string(), NativeOs.hostname(), path];
    assert_eq!(expected.trim_end(), actual.join("\n"));
    assert!(matches!(NativeEnv.get("NOT=A NAME"), JsValue::Undefined));
}

#[tokio::test]
async fn timers_wait_a_millisecond_when_the_delay_is_none_or_too_long() {
    let started = std::time::Instant::now();
    NativeClock::default().sleep(Duration::ZERO).await;
    NativeClock::default().sleep(Duration::from_millis(1 << 31)).await;
    let mut interval = NativeClock::default().interval(Duration::ZERO);
    interval.tick().await;
    interval.tick().await;
    let signal = NativeClock::default().timeout_signal(Duration::from_millis(5));
    signal.cancelled().await;
    assert_eq!(signal.reason().unwrap().name(), "TimeoutError");
    assert!((Duration::from_millis(9)..Duration::from_secs(2)).contains(&started.elapsed()));
}
