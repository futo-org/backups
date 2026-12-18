use std::sync::OnceLock;

use crate::sys;

fn probe() -> Result<(), String> {
    let failed = |name: &str, error: std::io::Error| format!("{name}: {error}");
    sys::openat2(None, c"/", libc::O_PATH | libc::O_DIRECTORY, sys::RESOLVE_NO_SYMLINKS)
        .map_err(|error| failed("openat2", error))?;
    sys::open_tree_probe().map_err(|error| failed("open_tree", error))?;
    for (name, number) in [
        ("move_mount", libc::SYS_move_mount),
        ("mount_setattr", libc::SYS_mount_setattr),
        ("close_range", libc::SYS_close_range),
    ] {
        if !sys::syscall_exists(number) {
            return Err(format!("{name}: not implemented"));
        }
    }
    Ok(())
}

pub fn missing() -> Option<&'static str> {
    static MISSING: OnceLock<Option<String>> = OnceLock::new();
    MISSING.get_or_init(|| probe().err()).as_deref()
}

pub fn supported() -> bool {
    missing().is_none()
}
