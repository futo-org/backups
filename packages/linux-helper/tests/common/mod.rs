#![allow(dead_code)]

use std::collections::HashMap;
use std::ffi::CString;
use std::os::fd::{FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus};
use std::time::Duration;

use futo_backups_helper::engine::{Engine, Job, Request};
use futo_backups_helper::journal::Cleaned;
use futo_backups_helper::namespace::{self, Credentials};
use futo_backups_helper::reaper;

pub const NOBODY: u32 = 65534;

pub fn enabled(variable: &str) -> bool {
    std::env::var(variable).as_deref() == Ok("1")
}

pub fn privileged() -> bool {
    let enabled = enabled("FUTO_HELPER_PRIVILEGED_TESTS");
    if enabled {
        assert_eq!(unsafe { libc::geteuid() }, 0, "privileged tests must run as root");
    }
    enabled
}

pub fn sh(script: &str) -> String {
    let output = Command::new("bash").args(["-euo", "pipefail", "-c", script]).output().expect("bash runs");
    assert!(
        output.status.success(),
        "`{script}` failed ({}):\n{}{}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

pub fn sh_quiet(script: &str) -> bool {
    Command::new("bash").args(["-c", script]).output().is_ok_and(|output| output.status.success())
}

pub fn wait_until(what: &str, timeout: Duration, mut done: impl FnMut() -> bool) {
    let deadline = std::time::Instant::now() + timeout;
    while !done() {
        assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(200));
    }
}

pub struct Scratch {
    pub root: PathBuf,
    undo: Vec<String>,
    pub preserve: std::cell::Cell<bool>,
}

impl Scratch {
    pub fn new(name: &str) -> Self {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        let base =
            std::env::var_os("FUTO_HELPER_TEST_DIR").map_or_else(|| "/var/tmp/futo-helper-tests".into(), PathBuf::from);
        let _ = std::fs::DirBuilder::new().mode(0o755).create(&base);
        let metadata = std::fs::symlink_metadata(&base).unwrap();
        assert!(
            metadata.is_dir() && metadata.uid() == 0 && metadata.mode() & 0o022 == 0,
            "{} must be a directory only root can write",
            base.display()
        );
        let random = futo_backups_helper::journal::new_job_id().unwrap();
        let root = base.join(format!("{name}-{random}"));
        std::fs::DirBuilder::new().mode(0o755).create(&root).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).unwrap();
        Self { root, undo: Vec::new(), preserve: std::cell::Cell::new(false) }
    }

    pub fn on_drop(&mut self, command: impl Into<String>) {
        self.undo.push(command.into());
    }

    pub fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    pub fn dir(&self, rel: &str) -> PathBuf {
        let dir = self.path(rel);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        dir
    }

    pub fn loop_device(&mut self, name: &str, size: &str) -> String {
        let image = self.path(&format!("{name}.img"));
        let device =
            sh(&format!("truncate -s {size} '{}' && losetup --find --show '{}'", image.display(), image.display()))
                .trim()
                .to_owned();
        self.on_drop(format!("losetup -d {device}"));
        device
    }

    pub fn mount(&mut self, options: &str, source: &str, target: &Path) {
        std::fs::create_dir_all(target).unwrap();
        sh(&format!("mount {options} '{source}' '{}'", target.display()));
        self.on_drop(format!("umount -R '{}'", target.display()));
    }

    pub fn btrfs(&mut self, name: &str) -> (String, PathBuf) {
        let device = self.loop_device(name, "1G");
        sh(&format!("mkfs.btrfs -q -f {device}"));
        let top = self.path(&format!("{name}-top"));
        self.mount("-o subvolid=5", &device, &top);
        (device, top)
    }

    pub fn engine(&self, restic: &Path) -> Engine {
        let state = self.path("state");
        let runtime = self.path("run");
        Engine::open(&state, &runtime, restic.to_path_buf(), Duration::ZERO).unwrap().expect("journal lock is free")
    }

    pub fn fake_restic(&self) -> PathBuf {
        self.fake_restic_at(&self.path("fake-restic"))
    }

    pub fn fake_restic_at(&self, path: &Path) -> PathBuf {
        let script = path.to_path_buf();
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(
            &script,
            "#!/bin/sh\n\
             out=$2\n\
             while [ ! -e \"$out/go\" ]; do sleep 0.1; done\n\
             sh \"$out/probe.sh\" > \"$out/report.tmp\" 2>&1\n\
             mv \"$out/report.tmp\" \"$out/report\"\n",
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    pub fn out_dir(&self, name: &str, probe: &str) -> PathBuf {
        let out = self.dir(name);
        std::fs::write(out.join("probe.sh"), probe).unwrap();
        sh(&format!("chown {NOBODY}:{NOBODY} '{}'", out.display()));
        out
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        for command in self.undo.iter().rev() {
            if !sh_quiet(command) {
                eprintln!("cleanup failed: {command}");
            }
        }
        if !self.preserve.get() {
            sh_quiet(&format!("rm -rf --one-file-system '{}'", self.root.display()));
        }
    }
}

pub struct Running<'a> {
    engine: &'a Engine,
    job: Option<Job>,
    exited: bool,
}

impl<'a> Running<'a> {
    pub fn start(engine: &'a Engine, request: Request) -> Self {
        reaper::become_subreaper().unwrap();
        Self::new(engine, engine.start(request).unwrap())
    }

    pub fn new(engine: &'a Engine, job: Job) -> Self {
        Self { engine, job: Some(job), exited: false }
    }

    pub fn wait(&mut self) -> ExitStatus {
        self.exited = true;
        self.job.as_mut().expect("a running job is held until finished").wait_blocking().unwrap()
    }

    pub fn finish(mut self) -> Cleaned {
        let job = self.job.take().expect("a running job is finished once");
        self.stop(job)
    }

    fn stop(&self, mut job: Job) -> Cleaned {
        if !self.exited {
            namespace::signal(&job.pidfd, libc::SIGKILL);
            let _ = job.wait_blocking();
        }
        self.engine.finish(&job)
    }
}

impl std::ops::Deref for Running<'_> {
    type Target = Job;

    fn deref(&self) -> &Job {
        self.job.as_ref().expect("a running job is held until finished")
    }
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        let Some(job) = self.job.take() else {
            return;
        };
        let id = job.id.clone();
        for problem in self.stop(job).problems {
            eprintln!("backup {id}: {problem}");
        }
    }
}

pub fn open_path(path: &Path) -> OwnedFd {
    let path = CString::new(path.as_os_str().as_bytes()).unwrap();
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC) };
    assert!(fd >= 0, "open {path:?}: {}", std::io::Error::last_os_error());
    unsafe { OwnedFd::from_raw_fd(fd) }
}

pub fn open_output(path: &Path) -> OwnedFd {
    std::fs::File::create(path).unwrap().into()
}

pub fn nobody() -> Credentials {
    Credentials { uid: NOBODY, gid: NOBODY, groups: vec![NOBODY] }
}

pub fn request(
    folders: &[&Path],
    writable: &[&Path],
    out: &Path,
    args: Vec<String>,
    env: HashMap<String, String>,
) -> Request {
    Request {
        credentials: nobody(),
        caller: None,
        folders: folders.iter().map(|path| open_path(path)).collect(),
        writable: writable.iter().map(|path| open_path(path)).collect(),
        stdout: open_output(&out.join("stdout")),
        stderr: open_output(&out.join("stderr")),
        args,
        env,
    }
}

pub fn fake_args(out: &Path) -> Vec<String> {
    vec!["backup".into(), out.display().to_string()]
}

pub fn report(out: &Path) -> HashMap<String, String> {
    let text = std::fs::read_to_string(out.join("report")).expect("the fake restic wrote a report");
    text.lines()
        .filter_map(|line| line.split_once('='))
        .map(|(key, value)| (key.to_owned(), value.trim().to_owned()))
        .collect()
}

pub fn write(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
}

pub fn restic_binary() -> PathBuf {
    std::env::var_os("FUTO_HELPER_TEST_RESTIC")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.mise/bin/restic"))
}
