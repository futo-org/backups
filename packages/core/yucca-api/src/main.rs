use std::process::ExitCode;
use std::sync::Arc;

use yucca_api::app::Machine;
use yucca_api::commands::execute;

/// Node undoes what the parent process ignored: a role stops at SIGINT even if a script started it in the background.
#[cfg(unix)]
fn restore_signals() {
    for signal in (1..32).filter(|signal| ![libc::SIGKILL, libc::SIGSTOP, libc::SIGPIPE].contains(signal)) {
        unsafe { libc::signal(signal, libc::SIG_DFL) };
    }
}

#[cfg(not(unix))]
fn restore_signals() {}

fn main() -> ExitCode {
    restore_signals();
    let machine = Machine { env: Arc::new(host::NativeEnv), ctx: Box::new(host::ctx) };
    let arguments = std::env::args_os().skip(1).map(|argument| argument.to_string_lossy().into_owned());
    match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime.block_on(execute(arguments, machine)),
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
