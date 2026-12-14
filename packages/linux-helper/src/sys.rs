use std::ffi::{CStr, CString, OsString};
use std::io;
use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};

use crate::model::Identity;

pub const RESOLVE_NO_XDEV: u64 = 0x01;
pub const RESOLVE_NO_MAGICLINKS: u64 = 0x02;
pub const RESOLVE_NO_SYMLINKS: u64 = 0x04;
pub const RESOLVE_BENEATH: u64 = 0x08;
pub const RESOLVE_IN_ROOT: u64 = 0x10;
pub const RESOLVE_STRICTLY_BENEATH: u64 = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_XDEV;

pub const OPEN_TREE_CLONE: u32 = 0x1;
pub const MOVE_MOUNT_F_EMPTY_PATH: u32 = 0x4;
pub const MOVE_MOUNT_T_EMPTY_PATH: u32 = 0x40;
pub const MOUNT_ATTR_RDONLY: u64 = 0x1;
pub const MOUNT_ATTR_NOSUID: u64 = 0x2;
pub const MOUNT_ATTR_NODEV: u64 = 0x4;
pub const MOUNT_ATTR_NOEXEC: u64 = 0x8;
pub const CLOSE_RANGE_CLOEXEC: u32 = 0x4;
const STATX_MNT_ID: u32 = 0x1000;

#[repr(C)]
struct OpenHow {
    flags: u64,
    mode: u64,
    resolve: u64,
}

#[repr(C)]
struct MountAttr {
    attr_set: u64,
    attr_clr: u64,
    propagation: u64,
    userns_fd: u64,
}

pub fn cstring(path: &Path) -> io::Result<CString> {
    CString::new(path.as_os_str().as_bytes()).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))
}

fn check(result: libc::c_long) -> io::Result<libc::c_long> {
    if result < 0 { Err(io::Error::last_os_error()) } else { Ok(result) }
}

fn owned(result: libc::c_long) -> io::Result<OwnedFd> {
    let fd = check(result)? as RawFd;
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

pub fn raw_openat2(dirfd: RawFd, path: &CStr, flags: libc::c_int, resolve: u64) -> RawFd {
    let how = OpenHow { flags: (flags | libc::O_CLOEXEC) as u64, mode: 0, resolve };
    unsafe {
        libc::syscall(libc::SYS_openat2, dirfd, path.as_ptr(), &how as *const OpenHow, std::mem::size_of::<OpenHow>())
            as RawFd
    }
}

pub fn raw_move_mount(tree: RawFd, target: RawFd) -> libc::c_int {
    let empty = c"".as_ptr();
    unsafe {
        libc::syscall(
            libc::SYS_move_mount,
            tree,
            empty,
            target,
            empty,
            MOVE_MOUNT_F_EMPTY_PATH | MOVE_MOUNT_T_EMPTY_PATH,
        ) as libc::c_int
    }
}

pub fn openat2(dirfd: Option<BorrowedFd>, path: &CStr, flags: libc::c_int, resolve: u64) -> io::Result<OwnedFd> {
    let dirfd = dirfd.map_or(libc::AT_FDCWD, |fd| fd.as_raw_fd());
    owned(raw_openat2(dirfd, path, flags, resolve) as libc::c_long)
}

pub fn open_dir_path(dirfd: Option<BorrowedFd>, path: &Path, resolve: u64) -> io::Result<OwnedFd> {
    openat2(dirfd, &cstring(path)?, libc::O_PATH | libc::O_DIRECTORY, resolve)
}

pub fn open_dir_read(dirfd: Option<BorrowedFd>, path: &Path, resolve: u64) -> io::Result<OwnedFd> {
    openat2(dirfd, &cstring(path)?, libc::O_RDONLY | libc::O_DIRECTORY, resolve)
}

pub fn reopen_dir_read(fd: BorrowedFd) -> io::Result<OwnedFd> {
    openat2(Some(fd), c".", libc::O_RDONLY | libc::O_DIRECTORY, RESOLVE_NO_XDEV)
}

pub fn open_tree_clone(fd: BorrowedFd) -> io::Result<OwnedFd> {
    owned(unsafe {
        libc::syscall(
            libc::SYS_open_tree,
            fd.as_raw_fd(),
            c"".as_ptr(),
            OPEN_TREE_CLONE | libc::O_CLOEXEC as u32 | libc::AT_EMPTY_PATH as u32,
        )
    })
}

pub fn open_tree_probe() -> io::Result<OwnedFd> {
    owned(unsafe { libc::syscall(libc::SYS_open_tree, libc::AT_FDCWD, c"/".as_ptr(), libc::O_CLOEXEC as u32) })
}

pub fn set_mount_attr(fd: BorrowedFd, set: u64, clear: u64) -> io::Result<()> {
    let attr = MountAttr { attr_set: set, attr_clr: clear, propagation: 0, userns_fd: 0 };
    check(unsafe {
        libc::syscall(
            libc::SYS_mount_setattr,
            fd.as_raw_fd(),
            c"".as_ptr(),
            libc::AT_EMPTY_PATH as u32,
            &attr as *const MountAttr,
            std::mem::size_of::<MountAttr>(),
        )
    })
    .map(drop)
}

pub fn syscall_exists(number: libc::c_long) -> bool {
    let result = unsafe { libc::syscall(number, -1, 0, -1, 0, 0) };
    result >= 0 || io::Error::last_os_error().raw_os_error() != Some(libc::ENOSYS)
}

pub fn fstat(fd: BorrowedFd) -> io::Result<libc::stat> {
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    check(unsafe { libc::fstat(fd.as_raw_fd(), stat.as_mut_ptr()) } as libc::c_long)?;
    Ok(unsafe { stat.assume_init() })
}

pub fn identity(fd: BorrowedFd) -> io::Result<Identity> {
    let stat = fstat(fd)?;
    Ok(Identity { dev: stat.st_dev, ino: stat.st_ino })
}

pub fn is_dir(stat: &libc::stat) -> bool {
    stat.st_mode & libc::S_IFMT == libc::S_IFDIR
}

pub fn mount_id(fd: BorrowedFd) -> io::Result<u32> {
    let mut statx = std::mem::MaybeUninit::<libc::statx>::zeroed();
    check(unsafe {
        libc::statx(
            fd.as_raw_fd(),
            c"".as_ptr(),
            libc::AT_EMPTY_PATH | libc::AT_SYMLINK_NOFOLLOW,
            STATX_MNT_ID,
            statx.as_mut_ptr(),
        )
    } as libc::c_long)?;
    let statx = unsafe { statx.assume_init() };
    if statx.stx_mask & STATX_MNT_ID == 0 {
        return Err(io::Error::from_raw_os_error(libc::ENOSYS));
    }
    Ok(statx.stx_mnt_id as u32)
}

pub fn fd_path(fd: BorrowedFd) -> io::Result<PathBuf> {
    let link = std::fs::read_link(format!("/proc/self/fd/{}", fd.as_raw_fd()))?;
    Ok(PathBuf::from(OsString::from_vec(link.into_os_string().into_vec())))
}

pub fn mount(source: &str, target: &Path, fstype: &str, flags: libc::c_ulong, data: &str) -> io::Result<()> {
    let source = CString::new(source).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))?;
    let fstype = CString::new(fstype).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))?;
    let data = CString::new(data).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))?;
    let target = cstring(target)?;
    check(unsafe { libc::mount(source.as_ptr(), target.as_ptr(), fstype.as_ptr(), flags, data.as_ptr().cast()) }
        as libc::c_long)
    .map(drop)
}

pub fn unmount_detach(target: &Path) -> io::Result<()> {
    let target = cstring(target)?;
    check(unsafe { libc::umount2(target.as_ptr(), libc::MNT_DETACH) } as libc::c_long).map(drop)
}

pub fn make_rslave_namespace() -> io::Result<()> {
    check(unsafe { libc::unshare(libc::CLONE_NEWNS) } as libc::c_long)?;
    check(unsafe {
        libc::mount(std::ptr::null(), c"/".as_ptr(), std::ptr::null(), libc::MS_REC | libc::MS_SLAVE, std::ptr::null())
    } as libc::c_long)
    .map(drop)
}

pub fn pidfd_open(pid: u32) -> io::Result<OwnedFd> {
    owned(unsafe { libc::syscall(libc::SYS_pidfd_open, pid as libc::pid_t, 0) })
}

pub fn pidfd_send_signal(fd: BorrowedFd, signal: libc::c_int) -> io::Result<()> {
    check(unsafe {
        libc::syscall(libc::SYS_pidfd_send_signal, fd.as_raw_fd(), signal, std::ptr::null::<libc::siginfo_t>(), 0)
    })
    .map(drop)
}

pub fn pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0; 2];
    check(unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } as libc::c_long)?;
    Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
}

pub fn mkdir_private(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    match std::fs::DirBuilder::new().mode(0o700).create(path) {
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        result => result,
    }
}

pub fn ensure_root_only_dir(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    std::fs::create_dir_all(path)?;
    let metadata = std::fs::symlink_metadata(path)?;
    if !metadata.is_dir() || metadata.uid() != 0 {
        return Err(io::Error::other(format!("{} is not a directory owned by root", path.display())));
    }
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

pub fn read_only_mount(fd: BorrowedFd) -> io::Result<bool> {
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    check(unsafe { libc::fstatvfs(fd.as_raw_fd(), stat.as_mut_ptr()) } as libc::c_long)?;
    Ok(unsafe { stat.assume_init() }.f_flag & libc::ST_RDONLY != 0)
}
