use super::*;
use crate::constants::MAX_BACKUP_PATHS;
use crate::private_bus::{PrivateBus, TestAuthority};
use std::fs::File;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

async fn connect(bus: &PrivateBus) -> (Arc<State>, Connection, zbus::Proxy<'static>) {
    let state = State::new(Engine::open_for_test(&bus.path(""), &bus.path("staging")).unwrap());
    let server = zbus::connection::Builder::address(bus.address())
        .serve_at(OBJECT_PATH, Helper { state: state.clone() })
        .name(BUS_NAME)
        .build()
        .await
        .unwrap();
    (state, server, proxy(bus).await)
}

async fn proxy(bus: &PrivateBus) -> zbus::Proxy<'static> {
    let client = zbus::connection::Builder::address(bus.address()).build().await.unwrap();
    zbus::proxy::Builder::new(&client)
        .destination(BUS_NAME)
        .path(OBJECT_PATH)
        .interface(BUS_NAME)
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await
        .unwrap()
}

#[tokio::test]
async fn probe_uses_a_single_channel_and_preserves_order() {
    let bus = PrivateBus::start();
    let (_state, _server, proxy) = connect(&bus).await;
    assert_eq!(proxy.get_property::<u32>("Protocol").await.unwrap(), 3);
    let paths: Vec<_> = (0..MAX_BACKUP_PATHS).rev().map(|i| bus.path(&i.to_string())).collect();
    let folders: Vec<_> = paths
        .iter()
        .map(|path| {
            std::fs::create_dir(path).unwrap();
            crate::sys::open_dir_path(None, path, 0).unwrap()
        })
        .collect();
    let channel = folder_channel::send(&folders, &[]).unwrap();
    let rows: Vec<ProbeFolder> = proxy.call("Probe", &(Fd::from(&channel),)).await.unwrap();
    assert_eq!(
        rows.iter().map(|row| row.path.as_str()).collect::<Vec<_>>(),
        paths.iter().map(|path| path.to_str().unwrap()).collect::<Vec<_>>()
    );
}

async fn start(proxy: &zbus::Proxy<'_>, channel: &UnixStream) -> zbus::Result<OwnedObjectPath> {
    let (_reader, output) = crate::sys::pipe().unwrap();
    start_with_output(proxy, channel, &output, "backup").await
}

async fn start_with_output(
    proxy: &zbus::Proxy<'_>,
    channel: &UnixStream,
    output: &StdOwnedFd,
    command: &str,
) -> zbus::Result<OwnedObjectPath> {
    let args = [command];
    let env = HashMap::<String, String>::new();
    proxy
        .call_with_flags(
            "StartBackup",
            zbus::proxy::MethodFlags::ALLOW_INTERACTIVE_AUTH,
            &(Fd::from(channel), Fd::from(output), Fd::from(output), args.as_slice(), env),
        )
        .await
        .map(Option::unwrap)
}

fn assert_error(error: zbus::Error, expected: &str, detail: &str) {
    assert!(
        matches!(&error, zbus::Error::MethodError(name, Some(message), _) if name.as_str() == expected && message.contains(detail)),
        "{error}"
    );
}

async fn rejected(proxy: &zbus::Proxy<'_>, channel: &UnixStream, probe: bool, detail: &str) {
    let result = if probe {
        proxy.call::<_, _, Vec<ProbeFolder>>("Probe", &(Fd::from(channel),)).await.map(|_| ())
    } else {
        start(proxy, channel).await.map(|_| ())
    };
    assert_error(result.unwrap_err(), "org.futo.Backups.Helper1.Error.InvalidArgs", detail);
}

fn set_caller_uid(state: &State, proxy: &zbus::Proxy<'_>, uid: u32) {
    state.caller_uids.lock().unwrap().insert(proxy.connection().unique_name().unwrap().clone(), uid);
}

fn frame(bytes: &[u8], fds: &[i32]) -> UnixStream {
    let (sender, receiver) = UnixStream::pair().unwrap();
    if !bytes.is_empty() {
        folder_channel::send_frame(sender.as_fd(), bytes, fds).unwrap();
    }
    receiver
}

#[tokio::test]
async fn malformed_channels_fail_on_the_private_bus_before_starting_work() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    let directory = crate::sys::open_dir_path(None, &bus.path(""), 0).unwrap();
    let readable = File::open(bus.path("")).unwrap();
    let dir = directory.as_raw_fd();
    let large = vec![dir; MAX_BACKUP_PATHS + 1];
    let cases: &[(&[u8], &[i32], &str, bool)] = &[
        (&[2, 0, 0, 0], &[dir], "descriptor count", true),
        (&[1, 0, 0, 0], &[dir, dir], "descriptor count", true),
        (&[1, 0, 0, 0], &[], "descriptor count", true),
        (&[1, 0, 0, 0], &[readable.as_raw_fd()], "O_PATH", true),
        (&[0, 0, 0, 0], &[], "no folders", false),
        (&[65, 0, 0, 0], &large, "too much data", true),
        (&[65, 0, 0, 0], &[], "at most 64", true),
        (&[1, 0], &[dir], "incomplete", true),
        (&[1, 0, 0, 0, 9], &[dir], "too much data", true),
        (&[], &[], "incomplete", true),
    ];
    set_caller_uid(&state, &proxy, 65534);
    for &(bytes, fds, detail, probe) in cases {
        rejected(&proxy, &frame(bytes, fds), false, detail).await;
        if probe {
            rejected(&proxy, &frame(bytes, fds), true, detail).await;
        }
    }
    rejected(&proxy, &frame(&[1, 0, 1, 0], &[dir, dir]), true, "no writable paths").await;

    assert!(state.slots.lock().is_empty());
    assert_eq!(state.next_job.load(Ordering::SeqCst), 1);
    assert!(!state.engine.has_leftovers());
    assert_eq!(std::fs::read_dir(bus.path("staging")).unwrap().count(), 0);
}

#[tokio::test]
async fn only_root_reaches_backup_argument_validation_without_polkit() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    let checks = Arc::new(Mutex::new(Vec::new()));
    let _authority = zbus::connection::Builder::address(bus.address())
        .serve_at(
            "/org/freedesktop/PolicyKit1/Authority",
            TestAuthority { action: ACTION_SNAPSHOT, checks: checks.clone(), ..Default::default() },
        )
        .name("org.freedesktop.PolicyKit1")
        .build()
        .await
        .unwrap();
    let directory = crate::sys::open_dir_path(None, &bus.path("staging"), 0).unwrap();
    let (_reader, output) = crate::sys::pipe().unwrap();
    let request = async |uid| {
        set_caller_uid(&state, &proxy, uid);
        let channel = folder_channel::send(std::slice::from_ref(&directory), &[]).unwrap();
        start_with_output(&proxy, &channel, &output, "restore").await.unwrap_err()
    };

    assert_error(request(0).await, "org.futo.Backups.Helper1.Error.InvalidArgs", "the first argument must be backup");
    assert!(checks.lock().unwrap().is_empty());
    assert_error(request(65534).await, "org.futo.Backups.Helper1.Error.AccessDenied", ACTION_SNAPSHOT);
    assert_eq!(checks.lock().unwrap().len(), 1);
    assert!(state.slots.lock().is_empty());
    assert_eq!(state.next_job.load(Ordering::SeqCst), 1);
}

fn vanished_directory() -> StdOwnedFd {
    let mut process = Command::new("cat").stdin(Stdio::piped()).spawn().unwrap();
    let process_fds = PathBuf::from(format!("/proc/{}/fd", process.id()));
    let vanished = crate::sys::open_dir_path(None, &process_fds, 0).unwrap();
    drop(process.stdin.take());
    assert!(process.wait().unwrap().success());
    assert!(crate::sys::fstat(vanished.as_fd()).is_err());
    vanished
}

#[tokio::test]
async fn a_probe_can_run_during_authorization_and_denial_precedes_writable_resolution() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    let entered = Arc::new(Notify::new());
    let reply = Arc::new(Notify::new());
    let _authority = zbus::connection::Builder::address(bus.address())
        .serve_at(
            "/org/freedesktop/PolicyKit1/Authority",
            TestAuthority {
                action: ACTION_SNAPSHOT,
                authorized: false,
                wait_for_reply: Some((entered.clone(), reply.clone())),
                ..Default::default()
            },
        )
        .name("org.freedesktop.PolicyKit1")
        .build()
        .await
        .unwrap();
    let uid = match unsafe { libc::geteuid() } {
        0 => 65534,
        uid => uid,
    };
    set_caller_uid(&state, &proxy, uid);
    let folder = bus.path("staging");
    let directory = crate::sys::open_dir_path(None, &folder, 0).unwrap();
    let descriptors = [directory.as_raw_fd(); MAX_BACKUP_PATHS];
    let [low, high] = (MAX_BACKUP_PATHS as u16).to_le_bytes();
    let vanished = vanished_directory();
    let channel = folder_channel::send(std::slice::from_ref(&directory), &[vanished]).unwrap();
    let pending = tokio::spawn({
        let proxy = proxy.clone();
        async move { start(&proxy, &channel).await }
    });
    let bound = Duration::from_secs(3);
    tokio::time::timeout(bound, entered.notified()).await.unwrap();
    assert!(state.folder_readers.lock().unwrap().is_empty());

    let (_reader, output) = crate::sys::pipe().unwrap();
    let output_path = crate::sys::fd_path(output.as_fd()).unwrap();
    let open_fds = |socket: &Path| {
        std::fs::read_dir("/proc/self/fd")
            .unwrap()
            .filter_map(|entry| std::fs::read_link(entry.unwrap().path()).ok())
            .filter(|target| target == &folder || target == &output_path || target == socket)
            .count()
    };
    for _ in 0..4 {
        let channel = frame(&[low, high, 0, 0], &descriptors);
        let socket = crate::sys::fd_path(channel.as_fd()).unwrap();
        let before = open_fds(&socket);
        let error = tokio::time::timeout(bound, async {
            tokio::select! {
                biased;
                () = entered.notified() => panic!("a second StartBackup reached polkit"),
                result = start_with_output(&proxy, &channel, &output, "backup") => result.unwrap_err(),
            }
        })
        .await
        .unwrap();
        assert_error(error, "org.futo.Backups.Helper1.Error.Busy", "a backup is already running");
        assert_eq!(open_fds(&socket), before);
        let (folders, _) = folder_channel::receive(channel.into(), false, Instant::now() + bound).unwrap();
        assert_eq!(folders.len(), MAX_BACKUP_PATHS);
    }

    let empty = folder_channel::send(&[], &[]).unwrap();
    let rows: Vec<ProbeFolder> =
        tokio::time::timeout(bound, proxy.call("Probe", &(Fd::from(&empty),))).await.unwrap().unwrap();
    assert!(rows.is_empty());
    reply.notify_one();
    let error = tokio::time::timeout(bound, pending).await.unwrap().unwrap().unwrap_err();
    assert_error(error, "org.futo.Backups.Helper1.Error.AccessDenied", ACTION_SNAPSHOT);
    assert!(state.slots.lock().is_empty());
    assert_eq!(state.next_job.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn shutting_down_during_authorization_refuses_the_start_without_waiting_for_polkit() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    let entered = Arc::new(Notify::new());
    let reply = Arc::new(Notify::new());
    let checks = Arc::new(Mutex::new(Vec::new()));
    let cancellations = Arc::new(Mutex::new(Vec::new()));
    let _authority = zbus::connection::Builder::address(bus.address())
        .serve_at(
            "/org/freedesktop/PolicyKit1/Authority",
            TestAuthority {
                action: ACTION_SNAPSHOT,
                authorized: true,
                wait_for_reply: Some((entered.clone(), reply.clone())),
                checks: checks.clone(),
                cancellations: cancellations.clone(),
            },
        )
        .name("org.freedesktop.PolicyKit1")
        .build()
        .await
        .unwrap();
    let uid = match unsafe { libc::geteuid() } {
        0 => 65534,
        uid => uid,
    };
    set_caller_uid(&state, &proxy, uid);
    let directory = crate::sys::open_dir_path(None, &bus.path("staging"), 0).unwrap();
    let channel = folder_channel::send(std::slice::from_ref(&directory), &[]).unwrap();
    let pending = tokio::spawn({
        let proxy = proxy.clone();
        async move { start(&proxy, &channel).await }
    });
    let bound = Duration::from_secs(3);
    tokio::time::timeout(bound, entered.notified()).await.unwrap();

    state.slots.stop();

    let error = tokio::time::timeout(bound, pending).await.unwrap().unwrap().unwrap_err();
    assert_error(error, "org.futo.Backups.Helper1.Error.Unsupported", "the helper is stopping");
    assert!(state.slots.lock().is_empty());
    assert_eq!(state.next_job.load(Ordering::SeqCst), 1);
    tokio::time::timeout(bound, async {
        while cancellations.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let sent = checks.lock().unwrap().clone();
    assert_eq!(sent.len(), 1);
    assert!(!sent[0].is_empty());
    assert_eq!(*cancellations.lock().unwrap(), sent);
    reply.notify_one();
}

#[tokio::test]
async fn an_unresolvable_folder_leaves_the_other_probe_rows_intact() {
    let bus = PrivateBus::start();
    let (_state, _server, proxy) = connect(&bus).await;
    let path = bus.path("staging");
    let directory = crate::sys::open_dir_path(None, &path, 0).unwrap();
    let vanished = vanished_directory();
    let stat_error = crate::sys::fstat(vanished.as_fd()).unwrap_err();
    let vanished_path = crate::sys::fd_path(vanished.as_fd()).unwrap();
    let channel = frame(&[2, 0, 0, 0], &[vanished.as_raw_fd(), directory.as_raw_fd()]);
    let rows: Vec<ProbeFolder> = proxy.call("Probe", &(Fd::from(&channel),)).await.unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].path, vanished_path.to_str().unwrap());
    assert!(!rows[0].snapshot);
    assert_eq!(rows[0].reason, "error");
    assert_eq!(rows[0].detail, stat_error.to_string());
    assert_eq!(rows[1].path, path.to_str().unwrap());
    assert_ne!(rows[1].reason, "error");
}

struct FolderPayload {
    readers: Arc<Mutex<HashSet<u32>>>,
    dropped: Option<oneshot::Sender<()>>,
}

impl Drop for FolderPayload {
    fn drop(&mut self) {
        assert!(self.readers.lock().unwrap().contains(&1000));
        assert_eq!(std::thread::current().name(), Some("folder-request"));
        let _ = self.dropped.take().unwrap().send(());
    }
}

#[tokio::test]
async fn a_worker_that_outlives_its_deadline_keeps_its_slot_until_it_returns() {
    let readers = Arc::new(Mutex::new(HashSet::from([1000])));
    let slot = FolderSlot { readers: readers.clone(), uid: 1000 };
    let (release, wait) = std::sync::mpsc::channel();
    let (entered, started) = oneshot::channel();
    let (expire, expiry) = oneshot::channel();
    let (dropped, disposed) = oneshot::channel();
    let payload_readers = readers.clone();
    let pending = tokio::spawn(slot.run_until(
        async { expiry.await.unwrap() },
        || true,
        folder_timeout,
        move || {
            entered.send(()).unwrap();
            wait.recv().unwrap();
            Ok(FolderPayload { readers: payload_readers, dropped: Some(dropped) })
        },
    ));
    started.await.unwrap();
    expire.send(()).unwrap();
    let result = pending.await.unwrap();
    assert!(matches!(result, Err(HelperError::InvalidArgs(_))));
    assert!(readers.lock().unwrap().contains(&1000));
    release.send(()).unwrap();
    disposed.await.unwrap();
    while !readers.lock().unwrap().is_empty() {
        tokio::task::yield_now().await;
    }
}

#[tokio::test]
async fn an_abandoned_result_is_disposed_of_on_its_worker() {
    let readers = Arc::new(Mutex::new(HashSet::from([1000])));
    let slot = FolderSlot { readers: readers.clone(), uid: 1000 };
    let (dropped, disposed) = oneshot::channel();
    let result = slot
        .run(Instant::now() + folder_channel::READ_LIMIT, folder_timeout, move || {
            Ok(FolderPayload { readers, dropped: Some(dropped) })
        })
        .await
        .unwrap();

    drop(result);

    tokio::time::timeout(Duration::from_secs(3), disposed).await.unwrap().unwrap();
}

#[tokio::test]
async fn a_silent_caller_times_out_while_other_bus_calls_complete() {
    let bus = PrivateBus::start();
    let state = State::new(Engine::open_for_test(&bus.path(""), &bus.path("staging")).unwrap());
    let (ready, server_ready) = oneshot::channel();
    let (stop, server_stop) = oneshot::channel::<()>();
    let server = std::thread::spawn({
        let state = state.clone();
        let address = bus.address().to_owned();
        move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
                let _server = zbus::connection::Builder::address(address.as_str())
                    .serve_at(OBJECT_PATH, Helper { state })
                    .name(BUS_NAME)
                    .build()
                    .await
                    .unwrap();
                ready.send(()).unwrap();
                let _ = server_stop.await;
            });
        }
    });
    let short = Duration::from_millis(800);
    tokio::time::timeout(short, server_ready).await.unwrap().unwrap();
    let (first, same_user, other_user) = tokio::join!(proxy(&bus), proxy(&bus), proxy(&bus));
    let uid = match unsafe { libc::geteuid() } {
        0 => 65534,
        uid => uid,
    };
    set_caller_uid(&state, &first, uid);
    set_caller_uid(&state, &same_user, uid);
    set_caller_uid(&state, &other_user, 0);
    let (_sender, channel) = UnixStream::pair().unwrap();
    let started = Instant::now();
    let pending = tokio::spawn(async move { rejected(&first, &channel, false, "in time").await });
    tokio::time::timeout(short, async {
        while state.folder_readers.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let directory = crate::sys::open_dir_path(None, &bus.path("staging"), 0).unwrap();
        let valid = folder_channel::send(&[directory], &[]).unwrap();
        let request = (Fd::from(&valid),);
        let (busy, rows, protocol) = tokio::join!(
            same_user.call::<_, _, Vec<ProbeFolder>>("Probe", &request),
            other_user.call::<_, _, Vec<ProbeFolder>>("Probe", &request),
            other_user.get_property::<u32>("Protocol"),
        );
        assert!(matches!(busy, Err(zbus::Error::MethodError(name, _, _)) if name.as_str() == "org.futo.Backups.Helper1.Error.Busy"));
        assert_eq!(rows.unwrap().len(), 1);
        assert_eq!(protocol.unwrap(), 3);
        assert!(!pending.is_finished());
    })
    .await
    .unwrap();
    tokio::time::timeout(Duration::from_secs(3), pending).await.unwrap().unwrap();
    assert!(started.elapsed() >= folder_channel::READ_LIMIT);
    tokio::time::timeout(short, async {
        while !state.folder_readers.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let empty = folder_channel::send(&[], &[]).unwrap();
        assert!(same_user.call::<_, _, Vec<ProbeFolder>>("Probe", &(Fd::from(&empty),)).await.unwrap().is_empty());
    })
    .await
    .unwrap();
    assert!(state.slots.lock().is_empty());
    assert_eq!(state.next_job.load(Ordering::SeqCst), 1);
    assert!(!state.engine.has_leftovers());
    assert_eq!(std::fs::read_dir(bus.path("staging")).unwrap().count(), 0);
    stop.send(()).unwrap();
    server.join().unwrap();
}

#[tokio::test]
async fn cleanup_precedes_finished_and_the_protocol_two_parser_still_reads_finished() {
    let bus = PrivateBus::start();
    let (_state, server, proxy) = connect(&bus).await;
    let client = proxy.connection();
    let destination = client.unique_name().unwrap().clone().into();
    let rule = zbus::MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface("org.futo.Backups.Helper1.Job")
        .build()
        .unwrap();
    let mut signals = zbus::MessageStream::for_match_rule(rule, client, None).await.unwrap();
    let path = format!("{JOB_PATH_PREFIX}/1");
    let emitter = SignalEmitter::new(&server, path.as_str()).unwrap().set_destination(destination);
    let report = FinishedCleanup::from(vec![crate::journal::PendingUnit {
        path: "tank/home@futo-backups-0123456789abcdef".into(),
        reason: "ZFS pool is not imported".into(),
    }]);
    let folder = FinishedFolder { path: "/home/alice".into(), source: "snapshot".into(), ..Default::default() };

    emit_job_result(&emitter, 3, vec![folder.clone()], report.clone(), "0123456789abcdef").await;

    for member in ["Cleanup", "Finished"] {
        let signal = tokio::time::timeout(Duration::from_secs(2), next(&mut signals)).await.unwrap().unwrap().unwrap();
        let header = signal.header();
        assert_eq!(header.path().unwrap().as_str(), path);
        assert_eq!(header.sender().unwrap(), server.unique_name().unwrap());
        assert_eq!(header.destination().unwrap().as_str(), client.unique_name().unwrap().as_str());
        assert_eq!(header.member().unwrap().as_str(), member);
        let body = signal.body();
        if member == "Cleanup" {
            assert_eq!(body.deserialize::<FinishedCleanup>().unwrap(), report);
        } else {
            assert_eq!(body.signature(), "iaa{sv}");
            let (exit_code, folders): (i32, Vec<FinishedFolder>) = body.deserialize().unwrap();
            assert_eq!(exit_code, 3);
            assert_eq!(folders.as_slice(), std::slice::from_ref(&folder));
        }
    }
}

#[tokio::test]
async fn root_can_probe_and_read_only_its_own_events_without_polkit() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    let checks = Arc::new(Mutex::new(Vec::new()));
    let _authority = serve_log_authority(
        &bus,
        TestAuthority { action: ACTION_RECENT_LOG, checks: checks.clone(), ..Default::default() },
    )
    .await;
    set_caller_uid(&state, &proxy, 0);
    state.recent_log.record(Some(65534), "another user's event".into());
    state.recent_log.record(None, "service ready".into());
    for method in ["Probe", "ProbeDiagnostics"] {
        let folder = crate::sys::open_dir_path(None, &bus.path(""), 0).unwrap();
        let channel = folder_channel::send(&[folder], &[]).unwrap();
        let rows: Vec<ProbeFolder> = proxy.call(method, &(Fd::from(&channel),)).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(Path::new(&rows[0].path), bus.path(""));
    }

    let lines: Vec<String> = proxy.call("RecentLog", &()).await.unwrap();
    assert_eq!(lines, ["service ready", "probe completed for 1 folder", "probe completed for 1 folder"]);
    assert!(proxy.call::<_, _, bool>("ConfirmOwner", &("",)).await.unwrap());
    assert_eq!(proxy.call::<_, _, u32>("CleanUp", &()).await.unwrap(), 0);
    assert!(checks.lock().unwrap().is_empty());

    set_caller_uid(&state, &proxy, 65534);
    assert!(!proxy.call::<_, _, bool>("ConfirmOwner", &("",)).await.unwrap());
    let error = proxy.call::<_, _, u32>("CleanUp", &()).await.unwrap_err();
    assert_error(error, "org.futo.Backups.Helper1.Error.AccessDenied", ACTION_CLEAN_UP);
    assert_eq!(checks.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn recent_log_filters_by_bus_uid_and_keeps_only_the_last_lines() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    let _authority = log_authority(&bus, true).await;
    let uid = unsafe { libc::geteuid() };
    state.recent_log.record(Some(uid), "evicted user event".into());
    for index in 0..RECENT_LOG_USER_CAPACITY - 2 {
        state.recent_log.record(Some(uid), index.to_string());
    }
    state.recent_log.record(None, "evicted service event".into());
    for index in 0..RECENT_LOG_SERVICE_CAPACITY - 1 {
        state.recent_log.record(None, format!("service event {index}"));
    }
    state.recent_log.record(Some(uid), "own folder".into());
    state.recent_log.record(None, "service ready".into());
    state.recent_log.record(Some(uid), "last event".into());
    for index in 0..=RECENT_LOG_USER_CAPACITY {
        state.recent_log.record(Some(uid.wrapping_add(1)), format!("other user's folder {index}"));
    }

    let lines: Vec<String> = proxy.call("RecentLog", &()).await.unwrap();
    assert_eq!(lines.len(), RECENT_LOG_USER_CAPACITY + RECENT_LOG_SERVICE_CAPACITY);
    assert_eq!(lines.first().unwrap(), "0");
    assert_eq!(&lines[lines.len() - 3..], ["own folder", "service ready", "last event"]);
    assert!(!lines.iter().any(|line| line.starts_with("other user") || line.starts_with("evicted")));
}

#[tokio::test]
async fn empty_probe_does_not_record_an_event() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    let receiver = frame(&[0, 0, 0, 0], &[]);

    let rows: Vec<ProbeFolder> = proxy.call("Probe", &(Fd::from(receiver.as_fd()),)).await.unwrap();
    assert!(rows.is_empty());
    assert!(state.recent_log.for_user(unsafe { libc::geteuid() }).is_empty());
}

#[tokio::test]
async fn a_stalled_diagnostic_probe_does_not_block_a_backup_probe() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    let uid = unsafe { libc::geteuid() };
    let (sender, receiver) = UnixStream::pair().unwrap();
    let diagnostic_client = proxy.clone();
    let diagnostics = tokio::spawn(async move {
        diagnostic_client.call::<_, _, Vec<ProbeFolder>>("ProbeDiagnostics", &(Fd::from(&receiver),)).await
    });
    tokio::time::timeout(Duration::from_secs(1), async {
        while !state.diagnostic_readers.lock().unwrap().contains(&uid) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();

    let folder = crate::sys::open_dir_path(None, &bus.path(""), 0).unwrap();
    let channel = folder_channel::send(&[folder], &[]).unwrap();
    let rows: Vec<ProbeFolder> = proxy.call("Probe", &(Fd::from(&channel),)).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert!(!diagnostics.is_finished());

    folder_channel::send_frame(sender.as_fd(), &[0, 0, 0, 0], &[]).unwrap();
    drop(sender);
    assert!(diagnostics.await.unwrap().unwrap().is_empty());
}

#[tokio::test]
async fn recent_log_times_out_when_polkit_does_not_reply_and_releases_busy() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    set_caller_uid(&state, &proxy, 65534);
    let entered = Arc::new(Notify::new());
    let _authority = serve_log_authority(
        &bus,
        TestAuthority {
            action: ACTION_RECENT_LOG,
            authorized: true,
            wait_for_reply: Some((entered.clone(), Arc::new(Notify::new()))),
            ..Default::default()
        },
    )
    .await;
    let call = tokio::spawn(async move { proxy.call::<_, _, Vec<String>>("RecentLog", &()).await });
    tokio::time::timeout(Duration::from_secs(3), entered.notified()).await.unwrap();
    assert_eq!(state.busy.load(Ordering::Acquire), 1);

    let error = tokio::time::timeout(FOLDER_PREPARATION_LIMIT + Duration::from_secs(3), call)
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert_error(error, "org.futo.Backups.Helper1.Error.Failed", "the authorization did not answer in time");
    assert_eq!(state.busy.load(Ordering::Acquire), 0);
}

#[tokio::test]
async fn recent_log_denial_is_access_denied() {
    let bus = PrivateBus::start();
    let (state, _server, proxy) = connect(&bus).await;
    set_caller_uid(&state, &proxy, 65534);
    let _authority = log_authority(&bus, false).await;
    let error = proxy.call::<_, _, Vec<String>>("RecentLog", &()).await.unwrap_err();
    assert_error(error, "org.futo.Backups.Helper1.Error.AccessDenied", ACTION_RECENT_LOG);
}

async fn log_authority(bus: &PrivateBus, authorized: bool) -> Connection {
    serve_log_authority(bus, TestAuthority { action: ACTION_RECENT_LOG, authorized, ..Default::default() }).await
}

async fn serve_log_authority(bus: &PrivateBus, authority: TestAuthority) -> Connection {
    zbus::connection::Builder::address(bus.address())
        .serve_at("/org/freedesktop/PolicyKit1/Authority", authority)
        .name("org.freedesktop.PolicyKit1")
        .build()
        .await
        .unwrap()
}
