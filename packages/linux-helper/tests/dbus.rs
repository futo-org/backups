mod common;
#[path = "common/private_bus.rs"]
mod private_bus;

use futo_backups_helper::journal;

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use common::*;
use serde_json::Value;

const USER: &str = "futohelpertest";
const RULE: &str = "/etc/polkit-1/rules.d/49-futo-backups-test.rules";
const CONFIG: &str = "/etc/futo-backups/helper.conf";
const HELPER: &str = "/usr/libexec/futo-backups/futo-backups-helper";
const BUSY: &str = "org.futo.Backups.Helper1.Error.Busy";
const RELOAD_BUS: &str = "dbus-send --system --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ReloadConfig >/dev/null";
const STARTED_WITHIN: Duration = Duration::from_secs(60);
const FINISHED_WITHIN: Duration = Duration::from_secs(120);

fn systemd() -> bool {
    Path::new("/run/systemd/system").exists()
}

fn data(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("data").join(name)
}

fn client_binary() -> PathBuf {
    let helper = PathBuf::from(env!("CARGO_BIN_EXE_futo-backups-helper"));
    let client = helper.parent().unwrap().join("examples/client");
    assert!(client.exists(), "build the client first: cargo build --example client ({})", client.display());
    client
}

struct Installation {
    files: Vec<String>,
    created_user: bool,
}

impl Installation {
    fn new(restic: &Path, home: &Path) -> Self {
        let helper = env!("CARGO_BIN_EXE_futo-backups-helper");
        let mut files = vec![
            (helper.to_owned(), HELPER.to_owned(), "0755"),
            (
                data("org.futo.Backups.Helper1.conf").display().to_string(),
                "/usr/share/dbus-1/system.d/org.futo.Backups.Helper1.conf".into(),
                "0644",
            ),
            (
                data("org.futo.Backups.Helper1.service").display().to_string(),
                "/usr/share/dbus-1/system-services/org.futo.Backups.Helper1.service".into(),
                "0644",
            ),
            (
                data("org.futo.backups.policy").display().to_string(),
                "/usr/share/polkit-1/actions/org.futo.backups.policy".into(),
                "0644",
            ),
        ];
        if systemd() {
            for unit in ["futo-backups-helper.service", "futo-backups-helper-cleanup.service"] {
                files.push((data(unit).display().to_string(), format!("/etc/systemd/system/{unit}"), "0644"));
            }
        }
        for target in files.iter().map(|(_, target, _)| target.as_str()).chain([CONFIG, RULE]) {
            assert!(
                !Path::new(target).exists(),
                "{target} exists: run the D-Bus suite on a machine without the helper"
            );
        }
        let mut installation = Self { files: Vec::new(), created_user: false };
        for (source, target, mode) in &files {
            installation.install(source, target, mode);
        }
        installation.files.push(CONFIG.to_owned());
        sh(&format!("install -d -m 0755 /etc/futo-backups && printf 'restic=%s\\n' '{}' > {CONFIG}", restic.display()));
        installation.files.push(RULE.to_owned());
        sh(&format!(
            "install -d -m 0755 /etc/polkit-1/rules.d && cat > {RULE} <<'EOF'\n\
             polkit.addRule(function(action, subject) {{\n\
               if (action.id == \"org.futo.backups.snapshot-own-folders\" && subject.user == \"{USER}\") {{\n\
                 return polkit.Result.YES;\n\
               }}\n\
             }});\nEOF"
        ));
        if !sh_quiet(&format!("id -u {USER}")) {
            installation.created_user = true;
            sh(&format!("useradd --create-home --home-dir '{}' {USER}", home.display()));
        }
        if systemd() {
            sh("systemctl daemon-reload");
        }
        sh(RELOAD_BUS);
        std::thread::sleep(Duration::from_secs(1));
        installation
    }

    fn install(&mut self, source: &str, target: &str, mode: &str) {
        self.files.push(target.to_owned());
        sh(&format!("install -D -m {mode} '{source}' '{target}'"));
    }
}

impl Drop for Installation {
    fn drop(&mut self) {
        stop_helper();
        for file in &self.files {
            let _ = std::fs::remove_file(file);
        }
        if self.created_user {
            best_effort(&format!(
                "timeout 20 bash -c 'while pgrep -u {USER} >/dev/null; do sleep 0.2; done'; userdel --remove {USER}"
            ));
        }
        if systemd() {
            best_effort("systemctl daemon-reload");
        }
        best_effort(RELOAD_BUS);
    }
}

fn best_effort(command: &str) {
    if !sh_quiet(command) {
        eprintln!("cleanup failed: {command}");
    }
}

fn helper_pid() -> Option<String> {
    let pid = if systemd() {
        sh("systemctl show -p MainPID --value futo-backups-helper.service").trim().to_owned()
    } else {
        sh("pidof futo-backups-helper || true").trim().to_owned()
    };
    Some(pid).filter(|pid| !pid.is_empty() && pid != "0")
}

fn stop_helper() {
    if systemd() {
        sh_quiet("systemctl stop futo-backups-helper.service; systemctl reset-failed futo-backups-helper.service");
    } else if let Some(pid) = helper_pid() {
        sh_quiet(&format!("kill {pid}"));
    }
}

fn user_ids() -> (String, String) {
    (sh(&format!("id -u {USER}")).trim().to_owned(), sh(&format!("id -g {USER}")).trim().to_owned())
}

fn client(args: &[&str]) -> Command {
    let (uid, gid) = user_ids();
    let mut command = Command::new("setpriv");
    command
        .args([format!("--reuid={uid}"), format!("--regid={gid}"), "--init-groups".into()])
        .arg(client_binary())
        .args(args);
    command
}

fn client_json(args: &[&str]) -> Value {
    let output = client(args).output().unwrap();
    assert!(output.status.success(), "client {args:?} failed: {}", String::from_utf8_lossy(&output.stderr));
    serde_json::from_slice(&output.stdout).unwrap()
}

fn lines_of(stdout: ChildStdout) -> Receiver<String> {
    let (sender, lines) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if sender.send(line).is_err() {
                break;
            }
        }
    });
    lines
}

fn collected(stderr: ChildStderr) -> JoinHandle<String> {
    std::thread::spawn(move || {
        let mut text = String::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            eprintln!("client: {line}");
            text.push_str(&line);
            text.push('\n');
        }
        text
    })
}

struct RunningBackup {
    child: Child,
    lines: Receiver<String>,
}

impl RunningBackup {
    fn start(args: &[&str]) -> Self {
        Self::launch(&mut client(args), STARTED_WITHIN).unwrap_or_else(|(status, stderr)| {
            panic!("the client exited ({status}) before printing the job path: {stderr}")
        })
    }

    fn launch(command: &mut Command, retry_for: Duration) -> Result<Self, (ExitStatus, String)> {
        let retry_until = Instant::now() + retry_for;
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        loop {
            let mut child = command.spawn().unwrap();
            let lines = lines_of(child.stdout.take().unwrap());
            let errors = collected(child.stderr.take().unwrap());
            let mut running = Self { child, lines };
            match running.lines.recv_timeout(STARTED_WITHIN) {
                Ok(line) => {
                    let started: Value = serde_json::from_str(&line).unwrap();
                    assert!(
                        started["started"].as_str().unwrap().starts_with("/org/futo/Backups/Helper1/Job/"),
                        "{started}"
                    );
                    return Ok(running);
                }
                Err(RecvTimeoutError::Timeout) => {
                    panic!("timed out after {STARTED_WITHIN:?} waiting for the client to print the job path")
                }
                Err(RecvTimeoutError::Disconnected) => {
                    let status = running.child.wait().unwrap();
                    drop(running);
                    let stderr = errors.join().unwrap();
                    let busy = stderr.split_once(':').is_some_and(|(name, _)| name == BUSY);
                    if status.success() || !busy || Instant::now() >= retry_until {
                        return Err((status, stderr));
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    fn line(&self, what: &str, within: Duration) -> Value {
        match self.lines.recv_timeout(within) {
            Ok(line) => serde_json::from_str(&line).unwrap(),
            Err(RecvTimeoutError::Timeout) => panic!("timed out after {within:?} waiting for {what}"),
            Err(RecvTimeoutError::Disconnected) => panic!("the client exited before {what}"),
        }
    }

    fn finished(mut self) -> Value {
        let finished = self.line("Finished", FINISHED_WITHIN);
        assert!(self.child.wait().unwrap().success());
        finished
    }
}

impl Drop for RunningBackup {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn owned_by_user(path: &Path) {
    sh(&format!("chown -R {USER}: '{}'", path.display()));
}

fn job_snapshots(top: &Path) -> usize {
    sh(&format!("btrfs subvolume list -o '{}/@futo-backups-snapshots' 2>/dev/null || true", top.display()))
        .lines()
        .count()
}

#[test]
fn a_failed_installation_removes_what_it_installed() {
    if !privileged() || !enabled("FUTO_HELPER_DBUS_TESTS") {
        return;
    }
    let service = "/usr/share/dbus-1/system-services/org.futo.Backups.Helper1.service";
    assert!(!Path::new(HELPER).exists() && !Path::new(service).exists());
    let missing = data("missing").display().to_string();
    let failed = std::panic::catch_unwind(|| {
        let mut installation = Installation { files: Vec::new(), created_user: false };
        installation.install(env!("CARGO_BIN_EXE_futo-backups-helper"), HELPER, "0755");
        assert!(Path::new(HELPER).exists());
        installation.install(&missing, service, "0644");
    });
    let message = failed.unwrap_err().downcast_ref::<String>().cloned().unwrap_or_default();
    assert!(message.contains(&format!("'{missing}'")), "{message}");
    assert!(!Path::new(HELPER).exists());
    assert!(!Path::new(service).exists());
}

#[test]
fn subscribes_to_client_disconnects_before_taking_the_bus_name() {
    use zbus::fdo::MonitoringProxy;
    use zbus::{Connection, MatchRule, MessageStream};

    if !privileged() || !enabled("FUTO_HELPER_DBUS_TESTS") {
        return;
    }
    let scratch = Scratch::new("dbus-subscribe");
    let _installation = Installation::new(&scratch.fake_restic(), &scratch.path("user-home"));
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let monitor = Connection::system().await.unwrap();
        let mut messages = MessageStream::from(&monitor);
        let rules = ["AddMatch", "RequestName"].map(|member| {
            MatchRule::builder()
                .msg_type(zbus::message::Type::MethodCall)
                .interface("org.freedesktop.DBus")
                .member(member)
                .build()
                .unwrap()
        });
        MonitoringProxy::new(&monitor).await.unwrap().become_monitor(&rules, 0).await.unwrap();
        let activation = tokio::task::spawn_blocking(|| client_json(&["version"]));
        let subscribed = tokio::time::timeout(STARTED_WITHIN, async {
            use std::collections::HashSet;
            use std::future::poll_fn;
            use std::pin::Pin;
            use zbus::export::futures_core::Stream;

            let mut watchers = HashSet::new();
            while let Some(message) = poll_fn(|context| Pin::new(&mut messages).poll_next(context)).await {
                let message = message.unwrap();
                let header = message.header();
                let Some(sender) = header.sender() else { continue };
                match header.member().map(|member| member.as_str()) {
                    Some("AddMatch") => {
                        let body = message.body();
                        let rule: MatchRule<'_> = body.deserialize().unwrap();
                        if rule.member().is_some_and(|member| member.as_str() == "NameOwnerChanged")
                            && rule.args().is_empty()
                        {
                            watchers.insert(sender.to_owned());
                        }
                    }
                    Some("RequestName") => {
                        let (name, _): (String, u32) = message.body().deserialize().unwrap();
                        if name == futo_backups_helper::constants::BUS_NAME {
                            return watchers.contains(sender);
                        }
                    }
                    _ => (),
                }
            }
            panic!("the D-Bus monitor closed before the helper requested its name");
        })
        .await
        .expect("the helper did not request its bus name");
        activation.await.unwrap();
        assert!(subscribed, "the helper requested its name before subscribing to client disconnects");
    });
}

#[test]
fn termination_sends_finished_before_releasing_the_bus_name() {
    if !privileged() || !enabled("FUTO_HELPER_DBUS_TESTS") {
        return;
    }
    let scratch = Scratch::new("dbus-terminate");
    let restic = scratch.fake_restic();
    write(
        &restic,
        "#!/bin/sh\nout=$2\ntrap 'touch \"$out/cancelled\"' INT\ntouch \"$out/ready\"\n\
         while [ ! -e \"$out/go\" ]; do sleep 0.1; done\nexit 42\n",
    );
    let _installation = Installation::new(&restic, &scratch.path("user-home"));
    let folder = scratch.dir("plain");
    owned_by_user(&folder);
    let out = scratch.out_dir("out", "");
    owned_by_user(&out);
    let folder_arg = folder.display().to_string();
    let out_arg = out.display().to_string();
    let running = RunningBackup::start(&["backup", "--writable", &out_arg, &folder_arg, "--", "backup", &out_arg]);
    wait_until("fake restic to be ready", STARTED_WITHIN, || out.join("ready").exists());

    let pid = helper_pid().expect("the helper is running");
    sh(&format!("kill -TERM {pid}"));
    wait_until("fake restic to receive SIGINT", STARTED_WITHIN, || out.join("cancelled").exists());
    assert!(
        matches!(running.lines.recv_timeout(Duration::from_millis(500)), Err(RecvTimeoutError::Timeout)),
        "the client exited or finished while restic was still running"
    );
    write(&out.join("go"), "");
    assert_eq!(running.finished()["exit_code"], 42);
}

#[test]
fn helper_serves_the_system_bus() {
    if !privileged() || !enabled("FUTO_HELPER_DBUS_TESTS") {
        return;
    }
    let mut scratch = Scratch::new("dbus");
    let restic = scratch.fake_restic();
    let _installation = Installation::new(&restic, &scratch.path("user-home"));
    let read_only_source = scratch.dir("read-only-source");
    let read_only = scratch.path("read-only");
    let crowded = scratch.dir("crowded");
    owned_by_user(&read_only_source);
    owned_by_user(&crowded);
    scratch.mount("--bind -o ro", &read_only_source.display().to_string(), &read_only);
    scratch.mount("-t tmpfs", "tmpfs", &crowded.join("inner"));

    assert_eq!(client_json(&["version"]), Value::from(futo_backups_helper::constants::VERSION));
    let confirmation = client(&["confirm", "Show the recovery key"]).output().unwrap();
    assert_eq!(confirmation.status.code(), Some(1));
    let error = String::from_utf8_lossy(&confirmation.stderr);
    assert_eq!(error.split_once(':').map(|(name, _)| name), Some("org.futo.Backups.Helper1.Error.NoAgent"), "{error}");
    let cleaned = Command::new(client_binary()).arg("clean-up").output().unwrap();
    assert!(cleaned.status.success(), "{}", String::from_utf8_lossy(&cleaned.stderr));

    let plain = scratch.dir("plain");
    write(&plain.join("file"), "plain");
    owned_by_user(&plain);
    let out = scratch
        .out_dir("out-plain", &format!("echo \"file=$(cat {}/file)\"\necho \"uid=$(id -u)\"\n", plain.display()));
    owned_by_user(&out);
    write(&out.join("go"), "");
    let probe = client_json(&["probe", &plain.display().to_string()]);
    assert_eq!(probe[0]["path"], plain.display().to_string());
    let out_arg = out.display().to_string();
    let plain_arg = plain.display().to_string();
    let args = ["backup", "--writable", &out_arg, &plain_arg, "--", "backup", &out_arg];
    let mut next = client(&args);
    let mut first = RunningBackup::start(&args);
    let finished = first.line("Finished", FINISHED_WITHIN);
    let next = RunningBackup::launch(&mut next, Duration::ZERO).unwrap().finished();
    assert_eq!(next["exit_code"], 0, "{next}");
    assert!(first.child.wait().unwrap().success());
    assert_eq!(finished["exit_code"], 0, "{finished}");
    assert_eq!(finished["folders"][0]["path"], plain.display().to_string());
    let report = report(&out);
    assert_eq!(report.get("file").map(String::as_str), Some("plain"));
    assert_eq!(report.get("uid"), Some(&user_ids().0));

    let refused = |command: &mut Command, expected: &str| {
        let Err((status, stderr)) = RunningBackup::launch(command, STARTED_WITHIN) else {
            panic!("expected {expected:?}, but the backup started");
        };
        assert!(!status.success() && stderr.contains(expected), "expected {expected:?} ({status}): {stderr}");
    };
    refused(&mut client(&["backup", &plain.display().to_string(), "--", "restore", "latest"]), "InvalidArgs");
    let backup_args = |writable: &str| {
        vec!["backup".to_owned(), "--writable".into(), writable.into(), plain_arg.clone(), "--".into(), "backup".into()]
    };
    let (uid, gid) = user_ids();
    let confined_client = scratch.path("client");
    sh(&format!("install -m 0755 '{}' '{}'", client_binary().display(), confined_client.display()));
    let mut confined = Command::new("unshare");
    confined
        .args(["--user", "--mount", "--propagation", "slave"])
        .args(["--map-users=0:0:1", "--map-groups=0:0:1"])
        .args([format!("--map-users={uid}:{uid}:1"), format!("--map-groups={gid}:{gid}:1")])
        .args(["setpriv", &format!("--reuid={uid}"), &format!("--regid={gid}"), "--clear-groups"])
        .arg(&confined_client)
        .args(backup_args(&out_arg));
    refused(&mut confined, "own user namespace");
    refused(client(&[]).args(backup_args(&read_only.display().to_string())), "read-only mount");
    refused(client(&[]).args(backup_args(&crowded.display().to_string())), "has mounts below it");

    let root_out = scratch.dir("root-out");
    write(&root_out.join("probe.sh"), "id -u\n");
    write(&root_out.join("go"), "");
    let path = root_out.to_str().unwrap();
    let mut root = Command::new(client_binary());
    root.args(["backup", "--writable", path, &plain_arg, "--", "backup", path]);
    let finished = RunningBackup::launch(&mut root, Duration::ZERO).unwrap().finished();
    assert_eq!(finished["exit_code"], 0, "{finished}");
    assert_eq!(std::fs::read_to_string(root_out.join("report")).unwrap(), "0\n");

    if enabled("FUTO_HELPER_DBUS_SNAPSHOT_TESTS") {
        snapshots_through_the_bus(&mut scratch);
    }
}

fn snapshots_through_the_bus(scratch: &mut Scratch) {
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("@alice");
    sh(&format!("btrfs -q subvolume create '{}'", folder.display()));
    write(&folder.join("file"), "before");
    owned_by_user(&folder);
    let folder_arg = folder.display().to_string();
    let mut folders = vec![folder_arg.clone()];
    let mut probe_lines = format!("echo \"btrfs=$(cat {folder_arg}/file)\"\n");

    let device = scratch.loop_device("pv", "512M");
    let vg = format!("futodbus{}", std::process::id());
    sh(&format!("pvcreate -q {device} && vgcreate -q {vg} {device}"));
    scratch.on_drop(format!("vgremove -q -f -y {vg} && pvremove -q {device}"));
    sh(&format!(
        "lvcreate -q -L 256M -T {vg}/pool && \
         lvcreate -q -V 128M -T {vg}/pool -n data && mkfs.ext4 -q /dev/{vg}/data"
    ));
    let lvm = scratch.path("lvm");
    scratch.mount("", &format!("/dev/{vg}/data"), &lvm);
    write(&lvm.join("file"), "before");
    owned_by_user(&lvm);
    folders.push(lvm.display().to_string());
    probe_lines.push_str(&format!("echo \"lvm=$(cat {}/file)\"\n", lvm.display()));

    if enabled("FUTO_HELPER_ZFS_TESTS") {
        let pool = format!("futodbus{}", std::process::id());
        let image = scratch.path("vdev.img");
        let zfs = scratch.path("zfs");
        sh(&format!(
            "truncate -s 256M '{}' && zpool create -O mountpoint='{}' {pool} '{}'",
            image.display(),
            zfs.display(),
            image.display()
        ));
        scratch.on_drop(format!("zpool destroy -f {pool}"));
        write(&zfs.join("file"), "before");
        owned_by_user(&zfs);
        folders.push(zfs.display().to_string());
        probe_lines.push_str(&format!("echo \"zfs=$(cat {}/file)\"\n", zfs.display()));
    }

    let probe = client_json(&folders.iter().map(String::as_str).fold(vec!["probe"], |mut args, folder| {
        args.push(folder);
        args
    }));
    for entry in probe.as_array().unwrap() {
        assert_eq!(entry["snapshot"], true, "{probe}");
    }

    let out = scratch.out_dir("out-snapshot", &probe_lines);
    owned_by_user(&out);
    let out_arg = out.display().to_string();
    let mut args = vec!["backup", "--writable", &out_arg];
    args.extend(folders.iter().map(String::as_str));
    args.extend(["--", "backup", &out_arg]);
    let running = RunningBackup::start(&args);
    assert!(job_snapshots(&top) > 0);
    for folder in &folders {
        write(&Path::new(folder).join("file"), "after");
    }
    write(&out.join("go"), "");
    let finished = running.finished();
    assert_eq!(finished["exit_code"], 0, "{finished}");
    for folder in finished["folders"].as_array().unwrap() {
        assert_eq!(folder["source"], "snapshot", "{finished}");
    }
    let report = report(&out);
    let mut expected = vec!["btrfs", "lvm"];
    if enabled("FUTO_HELPER_ZFS_TESTS") {
        expected.push("zfs");
    }
    for key in expected {
        assert_eq!(report.get(key).map(String::as_str), Some("before"), "{key} in {report:?}");
    }
    assert_eq!(job_snapshots(&top), 0);
    assert!(!sh(&format!("lvs --noheadings -o lv_name {vg}")).contains("_futo_"));

    let out = scratch.out_dir("out-disconnect", "echo never=1\n");
    owned_by_user(&out);
    let out_arg = out.display().to_string();
    let running = RunningBackup::start(&["backup", "--writable", &out_arg, &folder_arg, "--", "backup", &out_arg]);
    assert!(
        matches!(running.lines.recv_timeout(Duration::from_secs(2)), Err(RecvTimeoutError::Timeout)),
        "the backup finished before its client went away"
    );
    drop(running);
    wait_until("the helper to clean up after a client that went away", Duration::from_secs(40), || {
        job_snapshots(&top) == 0
    });
    assert!(!out.join("report").exists());

    let out = scratch.out_dir("out-crash", "echo never=1\n");
    owned_by_user(&out);
    let out_arg = out.display().to_string();
    let running = RunningBackup::start(&["backup", "--writable", &out_arg, &folder_arg, "--", "backup", &out_arg]);
    assert!(job_snapshots(&top) > 0);
    let pid = helper_pid().expect("the helper is running");
    sh(&format!("kill -9 {pid}"));
    wait_until("restic to die with the helper", Duration::from_secs(20), || !sh_quiet("pgrep -f '[f]ake-restic'"));
    drop(running);
    assert!(job_snapshots(&top) > 0, "the crash should leave the snapshot for the next start to remove");
    if systemd() {
        sh_quiet("systemctl reset-failed futo-backups-helper.service");
    }
    assert_eq!(client_json(&["version"]), Value::from(futo_backups_helper::constants::VERSION));
    wait_until("the restarted helper to remove the leftover snapshot", Duration::from_secs(40), || {
        job_snapshots(&top) == 0
    });
}

struct PrivateHelper(Child);

impl PrivateHelper {
    fn start(bus: &private_bus::PrivateBus, scratch: &Scratch, restic: &Path) -> Self {
        Self(
            Command::new(env!("CARGO_BIN_EXE_futo-backups-helper"))
                .env("DBUS_SYSTEM_BUS_ADDRESS", bus.address())
                .env("STATE_DIRECTORY", scratch.path("state"))
                .env("RUNTIME_DIRECTORY", scratch.path("runtime"))
                .env("FUTO_BACKUPS_HELPER_RESTIC", restic)
                .spawn()
                .unwrap(),
        )
    }
}

impl Drop for PrivateHelper {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn root_backs_up_a_private_file_from_a_snapshot_with_only_dac_read_search() {
    if !privileged() {
        return;
    }
    let bus = private_bus::PrivateBus::start();
    let mut scratch = Scratch::new("root-backup");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    std::fs::create_dir(&folder).unwrap();
    let secret = folder.join("secret");
    write(&secret, "before");
    sh(&format!("chown {NOBODY}:{NOBODY} '{0}' && chmod 0600 '{0}'", secret.display()));
    let cache = scratch.dir("cache");
    let restic = scratch.fake_restic();
    write(
        &restic,
        r#"#!/usr/bin/python3
import ctypes, errno, os, pathlib, sys, time

folder, cache = map(pathlib.Path, sys.argv[2:])
(cache / "status").write_text(pathlib.Path("/proc/self/status").read_text())
while not (cache / "go").exists():
    time.sleep(0.05)
(cache / "copy").write_bytes((folder / "secret").read_bytes())
libc = ctypes.CDLL(None, use_errno=True)
if libc.mount(b"tmpfs", os.fsencode(folder), b"tmpfs", 0, None) != -1 or ctypes.get_errno() != errno.EPERM:
    sys.exit(1)
"#,
    );
    let _helper = PrivateHelper::start(&bus, &scratch, &restic);
    let root = || {
        let mut command = Command::new(client_binary());
        command.env("DBUS_SYSTEM_BUS_ADDRESS", bus.address());
        command
    };
    wait_until("the private helper to start", STARTED_WITHIN, || {
        root().arg("version").output().unwrap().status.success()
    });
    let confirmation = root().arg("confirm").output().unwrap();
    assert_eq!(confirmation.stdout, b"true\n");
    let cleanup = root().arg("clean-up").output().unwrap();
    assert_eq!(cleanup.stdout, b"0\n");
    let folder = folder.to_str().unwrap();
    let path = cache.to_str().unwrap();
    let stderr = scratch.path("stderr");
    let mut command = root();
    command.args(["backup", "--stderr"]).arg(&stderr).args(["--writable", path, folder, "--", "backup", folder, path]);
    let running = RunningBackup::launch(&mut command, Duration::ZERO).unwrap();
    let busy = root().args(["backup", folder, "--", "backup"]).output().unwrap();
    assert!(!busy.status.success() && String::from_utf8_lossy(&busy.stderr).contains(BUSY), "{busy:?}");
    write(&secret, "after");
    write(&cache.join("go"), "");
    let result = running.finished();
    assert_eq!(result["exit_code"], 0, "{result}: {}", std::fs::read_to_string(stderr).unwrap());
    assert_eq!(result["folders"][0]["source"], "snapshot", "{result}");
    assert_eq!(std::fs::read_to_string(cache.join("copy")).unwrap(), "before");
    let status = std::fs::read_to_string(cache.join("status")).unwrap();
    let fields: std::collections::HashMap<_, _> = status.lines().filter_map(|line| line.split_once(':')).collect();
    for field in ["Uid", "Gid"] {
        assert_eq!(fields[field].split_whitespace().collect::<Vec<_>>(), ["0"; 4], "{status}");
    }
    assert_eq!(fields["Groups"].trim(), "0");
    for field in ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"] {
        assert_eq!(fields[field].trim(), "0000000000000004", "{field} in {status}");
    }
    assert_eq!(fields["NoNewPrivs"].trim(), "1");
}

#[test]
fn probes_and_backs_up_over_a_private_bus_with_directory_channels() {
    use futo_backups_helper::constants::{ACTION_SNAPSHOT, BUS_NAME};
    use zbus::connection::Builder;
    use zbus::fdo::DBusProxy;

    if !privileged() {
        return;
    }
    let bus = private_bus::PrivateBus::start();
    let scratch = Scratch::new("private-dbus-channel");
    let restic = scratch.fake_restic();
    write(
        &restic,
        r#"#!/bin/sh
printf '%s\n' channel-backup
printf '%s\n' channel-stderr >&2
/bin/cat "$2/file" > "$3/copied"
"#,
    );
    let writable = scratch.out_dir("writable", "");
    let folders: Vec<_> = (0..18).map(|index| scratch.dir(&format!("folder-{index}"))).collect();
    write(&folders[0].join("file"), "the contents of the backup folder");
    let mut child = PrivateHelper::start(&bus, &scratch, &restic);
    let example = scratch.path("client");
    std::fs::copy(client_binary(), &example).unwrap();
    let run = |args: Vec<&str>| {
        let mut client = Command::new("setpriv");
        client
            .args(["--reuid=65534", "--regid=65534", "--groups=65534"])
            .arg(&example)
            .env("DBUS_SYSTEM_BUS_ADDRESS", bus.address())
            .args(args);
        client
    };

    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let authority = Builder::address(bus.address())
            .serve_at(
                "/org/freedesktop/PolicyKit1/Authority",
                private_bus::TestAuthority { action: ACTION_SNAPSHOT, authorized: true, ..Default::default() },
            )
            .name("org.freedesktop.PolicyKit1")
            .build()
            .await
            .unwrap();
        let names = DBusProxy::new(&authority).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while !names.name_has_owner(BUS_NAME.try_into().unwrap()).await.unwrap() {
                assert!(child.0.try_wait().unwrap().is_none());
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .unwrap();

        let paths: Vec<_> = folders.iter().map(|folder| folder.to_str().unwrap()).collect();
        let mut probe = run([vec!["probe"], paths.clone()].concat());
        let probe = tokio::task::spawn_blocking(move || probe.output().unwrap()).await.unwrap();
        assert!(probe.status.success(), "{}", String::from_utf8_lossy(&probe.stderr));
        let rows: Vec<Value> = serde_json::from_slice(&probe.stdout).unwrap();
        assert_eq!(rows.iter().map(|row| row["path"].as_str().unwrap()).collect::<Vec<_>>(), paths);

        let writable_path = writable.to_str().unwrap();
        let stdout = writable.join("stdout");
        let stderr = writable.join("stderr");
        let mut command = run([
            vec![
                "backup",
                "--writable",
                writable_path,
                "--stdout",
                stdout.to_str().unwrap(),
                "--stderr",
                stderr.to_str().unwrap(),
            ],
            paths.clone(),
            vec!["--", "backup", paths[0], writable_path],
        ]
        .concat());
        let result = tokio::task::spawn_blocking(move || {
            RunningBackup::launch(&mut command, Duration::ZERO).unwrap().finished()
        })
        .await
        .unwrap();
        assert_eq!(result["exit_code"], 0);
        assert_eq!(
            result["folders"].as_array().unwrap().iter().map(|row| row["path"].as_str().unwrap()).collect::<Vec<_>>(),
            paths
        );
        assert_eq!(std::fs::read_to_string(writable.join("copied")).unwrap(), "the contents of the backup folder");
        assert_eq!(std::fs::read_to_string(stdout).unwrap(), "channel-backup\n");
        assert_eq!(std::fs::read_to_string(stderr).unwrap(), "channel-stderr\n");
    });
}
