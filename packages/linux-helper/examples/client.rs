use std::collections::HashMap;
use std::ffi::CString;
use std::io::Write;
use std::os::fd::{FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::pin::Pin;
use std::process::ExitCode;
use std::time::Duration;

use futo_backups_helper::constants::BUS_NAME;
use futo_backups_helper::folder_channel;
use futo_backups_helper::wire::{FinishedCleanup, FinishedFolder, ProbeFolder};
use serde_json::json;
use zbus::export::futures_core::Stream;
use zbus::{Connection, Fd, MatchRule, MessageStream, OwnedObjectPath, proxy};

#[proxy(
    interface = "org.futo.Backups.Helper1",
    default_service = "org.futo.Backups.Helper1",
    default_path = "/org/futo/Backups/Helper1"
)]
trait Helper1 {
    fn probe(&self, folders_channel: Fd<'_>) -> zbus::Result<Vec<ProbeFolder>>;

    fn start_backup(
        &self,
        folders_channel: Fd<'_>,
        stdout: Fd<'_>,
        stderr: Fd<'_>,
        args: &[&str],
        env: HashMap<&str, &str>,
    ) -> zbus::Result<OwnedObjectPath>;

    fn confirm_owner(&self, reason: &str) -> zbus::Result<bool>;

    fn clean_up(&self) -> zbus::Result<u32>;

    #[zbus(property)]
    fn version(&self) -> zbus::Result<String>;
}

#[proxy(interface = "org.futo.Backups.Helper1.Job", default_service = "org.futo.Backups.Helper1")]
trait Job {
    fn cancel(&self) -> zbus::Result<()>;
}

fn open_path(path: &str) -> Result<OwnedFd, String> {
    let name = CString::new(Path::new(path).as_os_str().as_bytes()).map_err(|error| error.to_string())?;
    let fd = unsafe { libc::open(name.as_ptr(), libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC) };
    if fd < 0 {
        return Err(format!("{path}: {}", std::io::Error::last_os_error()));
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn output(path: Option<&str>) -> Result<OwnedFd, String> {
    let path = path.unwrap_or("/dev/null");
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map(Into::into)
        .map_err(|error| format!("{path}: {error}"))
}

fn print(value: serde_json::Value) {
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{value}");
    let _ = stdout.flush();
}

fn probe_json(folder: &ProbeFolder) -> serde_json::Value {
    json!({
        "path": folder.path, "filesystem": folder.filesystem, "method": folder.method, "snapshot": folder.snapshot,
        "reason": folder.reason, "detail": folder.detail,
        "nested": folder.nested.iter().map(|nested| json!({
            "path": nested.path, "filesystem": nested.filesystem, "method": nested.method, "snapshot": nested.snapshot,
            "source": nested.source, "reason": nested.reason, "detail": nested.detail,
        })).collect::<Vec<_>>(),
    })
}

fn finished_json(exit_code: i32, folders: &[FinishedFolder], cleanup: Option<&FinishedCleanup>) -> serde_json::Value {
    json!({
        "exit_code": exit_code,
        "cleanup": cleanup.map(|report| json!({
            "status": report.status,
            "units": report.units.iter().map(|unit| json!({"path": unit.path, "reason": unit.reason})).collect::<Vec<_>>(),
        })),
        "folders": folders.iter().map(|folder| json!({
            "path": folder.path, "source": folder.source, "reason": folder.reason, "filesystem": folder.filesystem,
            "detail": folder.detail, "nested": folder.nested,
        })).collect::<Vec<_>>(),
    })
}

#[derive(Default)]
struct Backup {
    folders: Vec<String>,
    writable: Vec<String>,
    env: Vec<(String, String)>,
    stdout: Option<String>,
    stderr: Option<String>,
    cancel_after: Option<u64>,
    args: Vec<String>,
}

fn parse_backup(args: &[String]) -> Result<Backup, String> {
    let mut backup = Backup::default();
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let mut value = || rest.next().cloned().ok_or(format!("{arg} needs a value"));
        match arg.as_str() {
            "--writable" => backup.writable.push(value()?),
            "--env" => {
                let pair = value()?;
                let (name, value) = pair.split_once('=').ok_or("--env takes NAME=VALUE")?;
                backup.env.push((name.to_owned(), value.to_owned()));
            }
            "--stdout" => backup.stdout = Some(value()?),
            "--stderr" => backup.stderr = Some(value()?),
            "--cancel-after" => {
                backup.cancel_after = Some(value()?.parse().map_err(|_| "--cancel-after takes seconds")?)
            }
            "--" => {
                backup.args = rest.cloned().collect();
                break;
            }
            folder => backup.folders.push(folder.to_owned()),
        }
    }
    Ok(backup)
}

async fn next<S: Stream + Unpin>(stream: &mut S) -> Option<S::Item> {
    std::future::poll_fn(|context| Pin::new(&mut *stream).poll_next(context)).await
}

async fn backup(connection: &Connection, helper: &Helper1Proxy<'_>, backup: Backup) -> Result<(), String> {
    let folders = backup.folders.iter().map(|path| open_path(path)).collect::<Result<Vec<_>, _>>()?;
    let writable = backup.writable.iter().map(|path| open_path(path)).collect::<Result<Vec<_>, _>>()?;
    let stdout = output(backup.stdout.as_deref())?;
    let stderr = output(backup.stderr.as_deref())?;
    let rule = MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .sender(BUS_NAME)
        .interface("org.futo.Backups.Helper1.Job")
        .build()
        .map_err(|error| error.to_string())?;
    let mut signals = MessageStream::for_match_rule(rule, connection, None).await.map_err(|error| error.to_string())?;
    let bus = zbus::fdo::DBusProxy::new(connection).await.map_err(|error| error.to_string())?;
    let mut owners =
        bus.receive_name_owner_changed_with_args(&[(0, BUS_NAME)]).await.map_err(|error| error.to_string())?;

    let args: Vec<&str> = backup.args.iter().map(String::as_str).collect();
    let env: HashMap<&str, &str> = backup.env.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
    let channel = folder_channel::send(&folders, &writable).map_err(|error| error.to_string())?;
    let path = helper
        .start_backup(Fd::from(&channel), Fd::from(&stdout), Fd::from(&stderr), &args, env)
        .await
        .map_err(|error| error.to_string())?;
    drop(channel);
    print(json!({ "started": path.as_str() }));

    let cancel_at = backup.cancel_after.map(|seconds| tokio::time::Instant::now() + Duration::from_secs(seconds));
    let mut cancelled = false;
    let mut cleanup = None;
    loop {
        let deadline = async {
            match cancel_at {
                Some(at) if !cancelled => tokio::time::sleep_until(at).await,
                _ => std::future::pending().await,
            }
        };
        tokio::select! {
            message = next(&mut signals) => {
                let message = message.ok_or("the bus connection closed")?.map_err(|error| error.to_string())?;
                if message.header().path().map(|signal_path| signal_path.as_str()) != Some(path.as_str()) {
                    continue;
                }
                match message.header().member().map(|member| member.as_str()) {
                    Some("Cleanup") => cleanup = Some(message.body().deserialize::<FinishedCleanup>().map_err(|error| error.to_string())?),
                    Some("Finished") => {
                        let (exit_code, folders): (i32, Vec<FinishedFolder>) =
                            message.body().deserialize().map_err(|error| error.to_string())?;
                        print(finished_json(exit_code, &folders, cleanup.as_ref()));
                        return Ok(());
                    }
                    _ => {}
                }
            }
            change = next(&mut owners) => {
                let gone = change.and_then(|change| change.args().ok().map(|args| args.new_owner().is_none()));
                if gone != Some(false) {
                    return Err("the helper went away before the backup finished".into());
                }
            }
            () = deadline => {
                cancelled = true;
                let job = JobProxy::builder(connection).path(path.clone()).build().await.map_err(|error| error.to_string())?;
                job.cancel().await.map_err(|error| error.to_string())?;
            }
        }
    }
}

async fn run(args: Vec<String>) -> Result<(), String> {
    let connection = Connection::system().await.map_err(|error| error.to_string())?;
    let helper = Helper1Proxy::new(&connection).await.map_err(|error| error.to_string())?;
    let failed = |error: zbus::Error| error.to_string();
    match args.first().map(String::as_str) {
        Some("version") => print(json!(helper.version().await.map_err(failed)?)),
        Some("probe") => {
            let folders = args[1..].iter().map(|path| open_path(path)).collect::<Result<Vec<_>, _>>()?;
            let channel = folder_channel::send(&folders, &[]).map_err(|error| error.to_string())?;
            let result = helper.probe(Fd::from(&channel)).await.map_err(failed)?;
            print(json!(result.iter().map(probe_json).collect::<Vec<_>>()));
        }
        Some("backup") => backup(&connection, &helper, parse_backup(&args[1..])?).await?,
        Some("confirm") => {
            print(json!(helper.confirm_owner(args.get(1).map_or("", String::as_str)).await.map_err(failed)?))
        }
        Some("clean-up") => print(json!(helper.clean_up().await.map_err(failed)?)),
        _ => {
            return Err("usage: client version | probe <dir>... | backup [--writable <dir>]... [--env N=V]... \
                        [--stdout <file>] [--stderr <file>] [--cancel-after <s>] <dir>... -- <restic args>... | \
                        confirm <reason> | clean-up"
                .into());
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("tokio runtime");
    match runtime.block_on(run(args)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
