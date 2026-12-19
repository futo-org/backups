use std::path::Path;

use crate::namespace::Credentials;
use crate::sys;

pub struct Account {
    pub gid: u32,
}

pub fn account(uid: u32) -> Result<Account, String> {
    let mut size = 16 * 1024;
    loop {
        let mut buffer = vec![0u8; size];
        let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
        let mut result = std::ptr::null_mut();
        let code =
            unsafe { libc::getpwuid_r(uid, entry.as_mut_ptr(), buffer.as_mut_ptr().cast(), buffer.len(), &mut result) };
        match code {
            libc::ERANGE if size < 1 << 24 => size *= 4,
            0 if result.is_null() => return Err(format!("user {uid} has no passwd entry")),
            0 => return Ok(Account { gid: unsafe { entry.assume_init() }.pw_gid }),
            code => return Err(format!("looking up user {uid}: {}", std::io::Error::from_raw_os_error(code))),
        }
    }
}

pub fn credentials(uid: u32, groups_from_bus: Option<&[u32]>) -> Result<Credentials, String> {
    let account = account(uid)?;
    let mut groups = groups_from_bus
        .filter(|groups| !groups.is_empty())
        .ok_or("the bus did not report the caller's groups")?
        .to_vec();
    groups.sort_unstable();
    groups.dedup();
    let gid = if groups.contains(&account.gid) { account.gid } else { groups[0] };
    Ok(Credentials { uid, gid, groups })
}

fn set_thread_filesystem_ids(uid: u32, gid: u32, groups: &[u32]) -> bool {
    unsafe {
        libc::syscall(libc::SYS_setgroups, groups.len(), groups.as_ptr()) == 0
            && libc::syscall(libc::SYS_setfsgid, gid) >= 0
            && libc::syscall(libc::SYS_setfsuid, uid) >= 0
            && libc::syscall(libc::SYS_setfsuid, u32::MAX) == uid as libc::c_long
            && libc::syscall(libc::SYS_setfsgid, u32::MAX) == gid as libc::c_long
    }
}

pub fn as_filesystem_user<T>(uid: u32, gid: u32, groups: &[u32], work: impl FnOnce() -> T) -> Option<T> {
    let mut own_groups = vec![0 as libc::gid_t; 1024];
    let count = unsafe { libc::syscall(libc::SYS_getgroups, own_groups.len(), own_groups.as_mut_ptr()) };
    own_groups.truncate(usize::try_from(count).ok()?);
    let result = set_thread_filesystem_ids(uid, gid, groups).then(work);
    if !set_thread_filesystem_ids(0, 0, &own_groups) {
        eprintln!("could not restore root's filesystem ids");
        std::process::abort();
    }
    result
}

pub fn reachable(user: &Credentials, path: &Path) -> bool {
    let Some(parent) = path.parent() else {
        return true;
    };
    let Ok(target) = sys::cstring(&parent.join(".")) else {
        return false;
    };
    let open = || {
        let resolve = sys::RESOLVE_NO_SYMLINKS | sys::RESOLVE_NO_MAGICLINKS;
        sys::openat2(None, &target, libc::O_PATH | libc::O_DIRECTORY, resolve).is_ok()
    };
    as_filesystem_user(user.uid, user.gid, &user.groups, open).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_groups_only_from_the_bus() {
        let root = credentials(0, Some(&[5, 0, 5])).unwrap();
        assert_eq!((root.gid, root.groups), (0, vec![0, 5]));
        let dropped = credentials(0, Some(&[27, 4])).unwrap();
        assert_eq!((dropped.gid, dropped.groups), (4, vec![4, 27]));
        assert!(credentials(0, None).is_err());
        assert!(credentials(0, Some(&[])).is_err());
    }
}
