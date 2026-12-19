use std::collections::BTreeMap;
use std::ffi::CString;
use std::io::{self, Read};
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::net::UnixDatagram;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};

use crate::model::Identity;
use crate::plan::{Outcome, settle};
use crate::{folder_channel, reaper, sys};

const NO_FD: RawFd = -1;
const RECORD: usize = 5;
pub const MASK_DIR: &std::ffi::CStr = c"empty";
pub const MASK_FILE: &std::ffi::CStr = c"file";

#[derive(Debug)]
pub struct Spec {
    pub parent: Option<usize>,
    pub path: CString,
    pub rel: CString,
    pub expect: Option<Identity>,
    pub primary: RawFd,
    pub fallback: RawFd,
    pub writable: bool,
}

impl Spec {
    pub fn new(path: &Path, parent: Option<(usize, &Path)>, expect: Option<Identity>) -> io::Result<Self> {
        let rel = match parent {
            Some((_, parent_path)) => path.strip_prefix(parent_path).map_err(io::Error::other)?.to_path_buf(),
            None => PathBuf::new(),
        };
        Ok(Self {
            parent: parent.map(|(index, _)| index),
            path: sys::cstring(path)?,
            rel: sys::cstring(&rel)?,
            expect,
            primary: NO_FD,
            fallback: NO_FD,
            writable: false,
        })
    }
}

#[derive(Clone, Debug)]
pub struct Credentials {
    pub uid: u32,
    pub gid: u32,
    pub groups: Vec<u32>,
}

pub struct Launch {
    pub runtime: PathBuf,
    pub mask: Option<OwnedFd>,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub stdout: OwnedFd,
    pub stderr: OwnedFd,
    pub credentials: Credentials,
    pub specs: Vec<Spec>,
}

pub struct Started {
    pub pid: u32,
    pub pidfd: OwnedFd,
    pub outcomes: Vec<Outcome>,
    pub errnos: Vec<i32>,
    pub exit: tokio::sync::oneshot::Receiver<io::Result<ExitStatus>>,
}

pub fn exit_code(status: &ExitStatus) -> i32 {
    status.code().or_else(|| status.signal().map(|signal| -signal)).unwrap_or(-1)
}

// Runs in the forked child before exec: only raw syscalls on memory allocated before the fork.
struct Child {
    specs: Vec<Spec>,
    trees: Vec<RawFd>,
    outcomes: Vec<Outcome>,
    errnos: Vec<i32>,
    report: Vec<u8>,
    credentials: Credentials,
    runtime: CString,
    mask: RawFd,
    status: RawFd,
    mount_socket: RawFd,
    helper_pid: libc::pid_t,
}

fn errno() -> i32 {
    unsafe { *libc::__errno_location() }
}

fn failed(code: i32) -> io::Error {
    io::Error::from_raw_os_error(code)
}

fn check(result: libc::c_long) -> io::Result<()> {
    if result < 0 { Err(failed(errno())) } else { Ok(()) }
}

const CAP_DAC_READ_SEARCH: u32 = 2;
const CAP_SYS_ADMIN: u32 = 21;
const LINUX_CAPABILITY_VERSION_3: u32 = 0x2008_0522;

#[repr(C)]
struct CapabilityHeader {
    version: u32,
    pid: libc::pid_t,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct CapabilityData {
    effective: u32,
    permitted: u32,
    inheritable: u32,
}

fn root_capabilities() -> [CapabilityData; 2] {
    let read = 1 << CAP_DAC_READ_SEARCH;
    [CapabilityData { effective: read, permitted: read, inheritable: read }, CapabilityData::default()]
}

fn drop_root_capabilities() -> io::Result<()> {
    let securebits = libc::SECBIT_NOROOT
        | libc::SECBIT_NOROOT_LOCKED
        | libc::SECBIT_NO_SETUID_FIXUP
        | libc::SECBIT_NO_SETUID_FIXUP_LOCKED;
    let mut header = CapabilityHeader { version: LINUX_CAPABILITY_VERSION_3, pid: 0 };
    let wanted = root_capabilities();
    let mut actual = [CapabilityData::default(); 2];
    unsafe {
        for capability in 0.. {
            let bounded = libc::prctl(libc::PR_CAPBSET_READ, capability, 0, 0, 0);
            if bounded < 0 && errno() == libc::EINVAL && capability > CAP_SYS_ADMIN {
                break;
            }
            check(bounded as libc::c_long)?;
            if capability == CAP_DAC_READ_SEARCH {
                if bounded != 1 {
                    return Err(failed(libc::EPERM));
                }
            } else if bounded == 1 {
                check(libc::prctl(libc::PR_CAPBSET_DROP, capability, 0, 0, 0) as libc::c_long)?;
            }
        }
        check(libc::prctl(libc::PR_SET_SECUREBITS, securebits, 0, 0, 0) as libc::c_long)?;
        check(libc::syscall(libc::SYS_capset, &header, wanted.as_ptr()))?;
        check(libc::prctl(libc::PR_CAP_AMBIENT, libc::PR_CAP_AMBIENT_RAISE, CAP_DAC_READ_SEARCH, 0, 0) as libc::c_long)?;
        check(libc::syscall(libc::SYS_capget, &mut header, actual.as_mut_ptr()))?;
        if actual != wanted || libc::prctl(libc::PR_CAPBSET_READ, CAP_SYS_ADMIN, 0, 0, 0) != 0 {
            return Err(failed(libc::EPERM));
        }
    }
    Ok(())
}

impl Child {
    fn target(&self, spec: &Spec, parent: Option<Outcome>) -> Result<RawFd, i32> {
        let fd = match (parent, spec.parent) {
            (Some(Outcome::Primary | Outcome::Fallback), Some(index)) => {
                let fd = sys::raw_openat2(self.trees[index], &spec.rel, libc::O_PATH, sys::RESOLVE_STRICTLY_BENEATH);
                if self.specs[index].writable { verified(fd, spec.expect)? } else { fd }
            }
            (Some(Outcome::Hidden), _) => return Err(libc::ENOENT),
            _ => {
                let expect = spec.expect.ok_or(libc::ENOENT)?;
                let fd = sys::raw_openat2(
                    libc::AT_FDCWD,
                    &spec.path,
                    libc::O_PATH,
                    sys::RESOLVE_NO_SYMLINKS | sys::RESOLVE_NO_MAGICLINKS,
                );
                verified(fd, Some(expect))?
            }
        };
        if fd < 0 { Err(errno()) } else { Ok(fd) }
    }

    fn bind(&mut self) -> io::Result<()> {
        for index in 0..self.specs.len() {
            let spec = &self.specs[index];
            let (primary, fallback, writable) = (spec.primary, spec.fallback, spec.writable);
            let parent = spec.parent.map(|parent| self.outcomes[parent]);
            let target = self.target(spec, parent);
            let first_error = std::cell::Cell::new(target.err().unwrap_or(0));
            let attach = |tree: RawFd| -> bool {
                let Ok(target) = target else {
                    return false;
                };
                if tree == NO_FD {
                    return false;
                }
                let attached = sys::raw_move_mount(tree, target) == 0;
                if !attached && first_error.get() == 0 {
                    first_error.set(errno());
                }
                attached
            };
            let outcome = if writable {
                if attach(primary) { Outcome::Primary } else { Outcome::Hidden }
            } else {
                settle(parent, || attach(primary), || attach(fallback))
            };
            let covered = matches!(parent, Some(Outcome::Primary | Outcome::Fallback));
            let masked = match target {
                Ok(target) if outcome == Outcome::Hidden && covered && !writable => self.mask(target),
                _ => Ok(()),
            };
            if let Ok(target) = target {
                unsafe { libc::close(target) };
            }
            masked?;
            if writable && outcome != Outcome::Primary {
                return Err(failed(if first_error.get() == 0 { libc::ENOENT } else { first_error.get() }));
            }
            self.trees[index] = match outcome {
                Outcome::Primary => primary,
                Outcome::Fallback => fallback,
                Outcome::Live | Outcome::Hidden => NO_FD,
            };
            self.outcomes[index] = outcome;
            self.errnos[index] = first_error.get();
        }
        Ok(())
    }

    fn mask(&self, target: RawFd) -> io::Result<()> {
        if self.mask == NO_FD {
            return Err(failed(libc::ENOENT));
        }
        let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
        check(unsafe { libc::fstat(target, stat.as_mut_ptr()) } as libc::c_long)?;
        let is_dir = unsafe { stat.assume_init() }.st_mode & libc::S_IFMT == libc::S_IFDIR;
        let path = if is_dir { MASK_DIR } else { MASK_FILE };
        let clone = unsafe {
            libc::syscall(libc::SYS_open_tree, self.mask, path.as_ptr(), sys::OPEN_TREE_CLONE | libc::O_CLOEXEC as u32)
        } as RawFd;
        if clone < 0 {
            return Err(failed(errno()));
        }
        let attached = sys::raw_move_mount(clone, target);
        let code = errno();
        unsafe { libc::close(clone) };
        if attached < 0 { Err(failed(code)) } else { Ok(()) }
    }

    fn detach_runtime(&self) -> io::Result<()> {
        let result = unsafe { libc::umount2(self.runtime.as_ptr(), libc::MNT_DETACH) };
        if result < 0 && !matches!(errno(), libc::EINVAL | libc::ENOENT) {
            return Err(failed(errno()));
        }
        Ok(())
    }

    fn attach_mask_source(&mut self) -> io::Result<()> {
        if self.mask == NO_FD {
            return Ok(());
        }
        let runtime = sys::raw_openat2(
            libc::AT_FDCWD,
            &self.runtime,
            libc::O_PATH | libc::O_DIRECTORY,
            sys::RESOLVE_NO_SYMLINKS | sys::RESOLVE_NO_MAGICLINKS,
        );
        if runtime < 0 {
            return Err(failed(errno()));
        }
        let attached = sys::raw_move_mount(self.mask, runtime);
        let code = errno();
        unsafe { libc::close(runtime) };
        if attached < 0 { Err(failed(code)) } else { Ok(()) }
    }

    fn drop_privileges(&self) -> io::Result<()> {
        let Credentials { uid, gid, groups } = &self.credentials;
        unsafe {
            check(libc::syscall(libc::SYS_setgroups, groups.len(), groups.as_ptr()))?;
            check(libc::syscall(libc::SYS_setresgid, *gid, *gid, *gid))?;
            check(libc::syscall(libc::SYS_setresuid, *uid, *uid, *uid))?;
            if *uid == 0 {
                drop_root_capabilities()?;
            } else if libc::syscall(libc::SYS_setresuid, 0, 0, 0) == 0 {
                return Err(failed(libc::EPERM));
            }
            check(libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) as libc::c_long)?;
            check(libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) as libc::c_long)?;
            if libc::getppid() != self.helper_pid {
                return Err(failed(libc::ESRCH));
            }
        }
        Ok(())
    }

    fn send_report(&mut self) -> io::Result<()> {
        for (index, (outcome, code)) in self.outcomes.iter().zip(&self.errnos).enumerate() {
            let record = &mut self.report[index * RECORD..(index + 1) * RECORD];
            record[0] = *outcome as u8;
            record[1..].copy_from_slice(&code.to_ne_bytes());
        }
        let mut written = 0;
        while written < self.report.len() {
            let remaining = &self.report[written..];
            let count = unsafe { libc::write(self.status, remaining.as_ptr().cast(), remaining.len()) };
            if count < 0 {
                if errno() == libc::EINTR {
                    continue;
                }
                return Err(failed(errno()));
            }
            written += count as usize;
        }
        Ok(())
    }

    fn enter(&mut self) -> io::Result<()> {
        unsafe {
            check(libc::setsid() as libc::c_long)?;
            check(libc::unshare(libc::CLONE_NEWNS) as libc::c_long)?;
            check(libc::mount(
                std::ptr::null(),
                c"/".as_ptr(),
                std::ptr::null(),
                libc::MS_REC | libc::MS_PRIVATE,
                std::ptr::null(),
            ) as libc::c_long)?;
        }
        let root = unsafe { libc::open(c"/".as_ptr(), libc::O_PATH | libc::O_CLOEXEC) };
        check(root as libc::c_long)?;
        let root = unsafe { OwnedFd::from_raw_fd(root) };
        folder_channel::send_frame(unsafe { BorrowedFd::borrow_raw(self.mount_socket) }, &[0], &[root.as_raw_fd()])?;
        drop(root);
        self.detach_runtime()?;
        self.attach_mask_source()?;
        self.bind()?;
        if self.mask != NO_FD {
            // Snapshot binds can hide the path where the mask source was attached.
            unsafe {
                check(libc::fchdir(self.mask) as libc::c_long)?;
                check(libc::umount2(c".".as_ptr(), libc::MNT_DETACH) as libc::c_long)?;
            }
        }
        unsafe { check(libc::chdir(c"/".as_ptr()) as libc::c_long)? };
        self.drop_privileges()?;
        self.send_report()?;
        unsafe { check(libc::syscall(libc::SYS_close_range, 3u32, u32::MAX, sys::CLOSE_RANGE_CLOEXEC)) }
    }
}

fn verified(fd: RawFd, expect: Option<Identity>) -> Result<RawFd, i32> {
    if fd >= 0 && !expect.is_some_and(|expect| matches_identity(fd, expect)) {
        unsafe { libc::close(fd) };
        return Err(libc::ESTALE);
    }
    Ok(fd)
}

fn matches_identity(fd: RawFd, expect: Identity) -> bool {
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe { libc::fstat(fd, stat.as_mut_ptr()) } != 0 {
        return false;
    }
    let stat = unsafe { stat.assume_init() };
    stat.st_dev == expect.dev && stat.st_ino == expect.ino
}

pub fn start(launch: Launch) -> io::Result<Started> {
    start_guarded(launch, drop)
}

pub(crate) fn start_guarded(
    launch: Launch,
    defer_cleanup: impl FnOnce(reaper::Pending) + Send + 'static,
) -> io::Result<Started> {
    let count = launch.specs.len();
    let (status_read, status_write) = sys::pipe()?;
    let (mount_read, mount_write) = UnixDatagram::pair()?;
    let uid = launch.credentials.uid;
    let mut child = Child {
        trees: vec![NO_FD; count],
        outcomes: vec![Outcome::Live; count],
        errnos: vec![0; count],
        report: vec![0; count * RECORD],
        specs: launch.specs,
        credentials: launch.credentials,
        runtime: sys::cstring(&launch.runtime)?,
        mask: launch.mask.as_ref().map_or(NO_FD, AsRawFd::as_raw_fd),
        status: status_write.as_raw_fd(),
        mount_socket: mount_write.as_raw_fd(),
        helper_pid: std::process::id() as libc::pid_t,
    };

    let mut command = Command::new(&launch.program);
    command
        .args(&launch.args)
        .env_clear()
        .envs(&launch.env)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::from(launch.stdout))
        .stderr(Stdio::from(launch.stderr));
    unsafe { command.pre_exec(move || child.enter()) };

    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (exit_tx, exit_rx) = tokio::sync::oneshot::channel();
    let mask = launch.mask;
    std::thread::Builder::new().name("restic".into()).spawn(move || {
        let spawned = reaper::spawn(&mut command);
        drop(status_write);
        drop(mount_write);
        drop(mask);
        let (mut process, _registration) = match spawned {
            Ok(process) => process,
            Err(error) => {
                let _ = started_tx.send(Err(error));
                return;
            }
        };
        let pgid = process.id();
        let mut mounts = Vec::new();
        let root_mount = folder_channel::recv(mount_read.as_fd(), &mut [0], &mut mounts).and_then(|_| {
            let [root] = mounts.as_slice() else {
                return Err(io::Error::other("the backup process did not report its root mount"));
            };
            sys::mount_id(root.as_fd())
        });
        let (root_mount, pidfd) = match root_mount {
            Ok(id) => (Some(id), sys::pidfd_open(pgid)),
            Err(error) => (None, Err(error)),
        };
        let mut startup_error = None;
        match pidfd {
            Ok(pidfd) => {
                if started_tx.send(Ok((pgid, pidfd))).is_err() {
                    let _ = process.kill();
                }
            }
            Err(error) => {
                let _ = process.kill();
                startup_error = Some(error);
            }
        }
        let exit = match reaper::wait_for_exit(pgid) {
            Ok(status) => {
                if let Err(error) = reaper::kill_job(pgid, uid, root_mount) {
                    eprintln!("could not confirm that backup group {pgid} stopped: {error}");
                    defer_cleanup(reaper::Pending { leader: process, _registration, uid, root_mount, _mounts: mounts });
                } else {
                    let _ = process.wait();
                    drop(mounts);
                }
                Ok(status)
            }
            Err(error) => {
                let _ = process.wait();
                Err(error)
            }
        };
        if let Some(error) = startup_error {
            let _ = started_tx.send(Err(error));
        } else {
            let _ = exit_tx.send(exit);
        }
    })?;
    let mut report = Vec::with_capacity(count * RECORD);
    let read = std::fs::File::from(status_read).read_to_end(&mut report);
    let (pgid, pidfd) = started_rx.recv().map_err(io::Error::other)??;
    let reported = read.and_then(|_| {
        if report.len() == count * RECORD {
            Ok(())
        } else {
            Err(io::Error::other("the backup process did not report its mounts"))
        }
    });
    if let Err(error) = reported {
        signal(&pidfd, libc::SIGKILL);
        let _ = exit_rx.blocking_recv();
        return Err(error);
    }
    let outcomes = report.chunks(RECORD).map(|record| Outcome::from_byte(record[0])).collect();
    let errnos = report.chunks(RECORD).map(|record| i32::from_ne_bytes(record[1..].try_into().unwrap())).collect();
    Ok(Started { pid: pgid, pidfd, outcomes, errnos, exit: exit_rx })
}

pub fn signal(pidfd: &OwnedFd, signal: libc::c_int) {
    let _ = sys::pidfd_send_signal(pidfd.as_fd(), signal);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_keeps_only_dac_read_search_in_all_three_capability_sets() {
        let [low, high] = root_capabilities();
        assert_eq!(low, CapabilityData { effective: 4, permitted: 4, inheritable: 4 });
        assert_eq!(high, CapabilityData::default());
    }
}
