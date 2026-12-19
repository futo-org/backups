use std::os::fd::{AsFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};

use crate::model::Identity;
use crate::{sys, users};

pub struct CallerProcess {
    pub pid: u32,
    pub pidfd: Option<OwnedFd>,
}

pub struct CallerView {
    root: OwnedFd,
}

fn namespace(path: &Path) -> Result<Identity, String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::metadata(path).map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(Identity { dev: metadata.dev(), ino: metadata.ino() })
}

fn effective_gid(pid: u32) -> Result<u32, String> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).map_err(|error| error.to_string())?;
    status
        .lines()
        .find_map(|line| line.strip_prefix("Gid:")?.split_whitespace().nth(1)?.parse().ok())
        .ok_or_else(|| "the caller's group is unknown".to_owned())
}

fn open_root(pid: u32) -> Result<OwnedFd, String> {
    let path = sys::cstring(&PathBuf::from(format!("/proc/{pid}/root"))).map_err(|error| error.to_string())?;
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC) };
    if fd < 0 {
        return Err(format!("the caller's root: {}", std::io::Error::last_os_error()));
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

const NS_GET_USERNS: libc::Ioctl = 0xb701;

fn open_namespace(pid: u32) -> Result<OwnedFd, String> {
    let path = sys::cstring(&PathBuf::from(format!("/proc/{pid}/ns/mnt"))).map_err(|error| error.to_string())?;
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) };
    if fd < 0 {
        return Err(format!("the caller's mount namespace: {}", std::io::Error::last_os_error()));
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn owning_user_namespace(mount_namespace: &OwnedFd) -> Result<Identity, String> {
    let fd = unsafe { libc::ioctl(std::os::fd::AsRawFd::as_raw_fd(mount_namespace), NS_GET_USERNS) };
    if fd < 0 {
        return Err(format!("the caller's user namespace: {}", std::io::Error::last_os_error()));
    }
    let fd = unsafe { OwnedFd::from_raw_fd(fd) };
    sys::identity(fd.as_fd()).map_err(|error| error.to_string())
}

pub fn view(process: &CallerProcess, uid: u32) -> Result<CallerView, String> {
    let pid = process.pid;
    let host = namespace(Path::new("/proc/self/ns/user"))?;
    let gid = effective_gid(pid)?;
    let inspect = || Ok::<_, String>((open_namespace(pid)?, open_root(pid)?));
    let (mount_namespace, root) =
        users::as_filesystem_user(uid, gid, &[gid], inspect).ok_or("could not take the caller's identity")??;
    if let Some(pidfd) = &process.pidfd {
        sys::pidfd_send_signal(pidfd.as_fd(), 0).map_err(|_| "the caller exited".to_owned())?;
    }
    if owning_user_namespace(&mount_namespace)? != host {
        return Err("the caller runs in a sandbox with its own user namespace".into());
    }
    Ok(CallerView { root })
}

impl CallerView {
    pub fn read_only(&self, path: &Path, identity: Identity) -> Result<bool, String> {
        let rel = path.strip_prefix("/").map_err(|_| format!("{} is not absolute", path.display()))?;
        let rel = if rel.as_os_str().is_empty() { Path::new(".") } else { rel };
        let resolve = sys::RESOLVE_IN_ROOT | sys::RESOLVE_NO_SYMLINKS | sys::RESOLVE_NO_MAGICLINKS;
        let fd = sys::openat2(
            Some(self.root.as_fd()),
            &sys::cstring(rel).map_err(|error| error.to_string())?,
            libc::O_PATH | libc::O_DIRECTORY,
            resolve,
        )
        .map_err(|error| format!("{}: {error}", path.display()))?;
        if sys::identity(fd.as_fd()).map_err(|error| error.to_string())? != identity {
            return Err(format!("{} is a different directory for the caller", path.display()));
        }
        sys::read_only_mount(fd.as_fd()).map_err(|error| error.to_string())
    }
}
