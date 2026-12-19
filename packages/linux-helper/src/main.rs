use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use futo_backups_helper::constants::{LOCK_WAIT, RUNTIME_DIR, VERSION};
use futo_backups_helper::engine::Engine;
use futo_backups_helper::{reaper, service, sys};

fn prepare_process() -> Result<(), String> {
    if unsafe { libc::geteuid() } != 0 {
        return Err("futo-backups-helper must run as root".into());
    }
    unsafe { libc::umask(0o077) };
    sys::make_rslave_namespace().map_err(|error| format!("private mount namespace: {error}"))
}

fn open_engine(wait: Duration) -> Result<Option<Engine>, String> {
    Engine::open_default(wait).map_err(|error| format!("state directory: {error}"))
}

fn runtime_directory() -> PathBuf {
    std::env::var_os("RUNTIME_DIRECTORY").map_or_else(|| RUNTIME_DIR.into(), PathBuf::from)
}

fn raise_open_file_limit() {
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } == 0 && limit.rlim_cur < limit.rlim_max {
        limit.rlim_cur = limit.rlim_max;
        unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) };
    }
}

fn serve() -> Result<(), String> {
    prepare_process()?;
    raise_open_file_limit();
    reaper::become_subreaper().map_err(|error| format!("subreaper: {error}"))?;
    let runtime = runtime_directory();
    sys::ensure_root_only_dir(&runtime).map_err(|error| format!("{}: {error}", runtime.display()))?;
    sys::mount("tmpfs", &runtime, "tmpfs", libc::MS_NOSUID | libc::MS_NODEV | libc::MS_NOEXEC, "mode=0700")
        .map_err(|error| format!("staging mount: {error}"))?;
    let engine = open_engine(LOCK_WAIT)?.ok_or("another helper holds the journal lock")?;
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?
        .block_on(service::serve(engine))
        .map_err(|error| error.to_string())
}

fn cleanup() -> Result<(), String> {
    prepare_process()?;
    let Some(engine) = open_engine(Duration::ZERO)? else {
        eprintln!("the helper is running and cleans up by itself");
        return Ok(());
    };
    let cleaned = engine.clean_all();
    eprintln!("removed {} leftover snapshots", cleaned.removed);
    if !cleaned.pending.is_empty() {
        eprintln!("{} snapshot removals are pending retry", cleaned.pending.len());
    }
    if cleaned.problems.is_empty() {
        return Ok(());
    }
    Err(cleaned.problems.join("\n"))
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        [] => serve(),
        ["--cleanup"] => cleanup(),
        ["--version"] => {
            println!("futo-backups-helper {VERSION}");
            Ok(())
        }
        _ => Err("usage: futo-backups-helper [--cleanup | --version]".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
