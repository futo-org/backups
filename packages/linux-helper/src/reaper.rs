use crate::constants::{ORPHAN_ROUND_DELAY, ORPHAN_ROUNDS};

pub fn become_subreaper() -> std::io::Result<()> {
    if unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

fn status_field(status: &str, name: &str) -> Option<u32> {
    status.lines().find_map(|line| line.strip_prefix(name)?.split_whitespace().next()?.parse().ok())
}

pub fn adopted_children(proc_root: &std::path::Path, helper: u32, uid: u32) -> Vec<u32> {
    let Ok(entries) = std::fs::read_dir(proc_root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok())
        .filter(|pid| {
            std::fs::read(proc_root.join(pid.to_string()).join("status")).is_ok_and(|status| {
                let status = String::from_utf8_lossy(&status);
                status_field(&status, "PPid:") == Some(helper) && status_field(&status, "Uid:") == Some(uid)
            })
        })
        .collect()
}

pub fn kill_orphans(uid: u32) -> usize {
    kill_orphans_with_rounds(uid, ORPHAN_ROUNDS)
}

fn kill_orphans_with_rounds(uid: u32, rounds: u32) -> usize {
    let helper = std::process::id();
    let proc = std::path::Path::new("/proc");
    for _ in 0..rounds {
        let orphans = adopted_children(proc, helper, uid);
        if orphans.is_empty() {
            return 0;
        }
        for &pid in &orphans {
            unsafe {
                libc::kill(pid as libc::pid_t, libc::SIGKILL);
            }
        }
        std::thread::sleep(ORPHAN_ROUND_DELAY);
        for &pid in &orphans {
            unsafe {
                libc::waitpid(pid as libc::pid_t, std::ptr::null_mut(), libc::WNOHANG);
            }
        }
    }
    adopted_children(proc, helper, uid).len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_a_child_reaped_in_the_last_round() {
        let _children = crate::private_bus::CHILD_PROCESSES.lock().unwrap_or_else(|error| error.into_inner());
        let mut child = std::process::Command::new("/bin/true").spawn().unwrap();
        let mut status = std::mem::MaybeUninit::<libc::siginfo_t>::uninit();
        // Wait for a zombie so the last round can reap it without a scheduling race.
        assert_eq!(
            unsafe { libc::waitid(libc::P_PID, child.id(), status.as_mut_ptr(), libc::WEXITED | libc::WNOWAIT) },
            0
        );
        let remaining = kill_orphans_with_rounds(unsafe { libc::getuid() }, 1);
        assert_eq!(child.wait().unwrap_err().raw_os_error(), Some(libc::ECHILD));
        assert_eq!(remaining, 0);
    }

    #[test]
    fn finds_adopted_children_with_non_utf8_names() {
        let proc = std::env::temp_dir().join(format!("futo-helper-reaper-{}", crate::journal::new_job_id().unwrap()));
        std::fs::create_dir_all(proc.join("1234")).unwrap();
        std::fs::write(proc.join("1234/status"), b"Name:\tchild\xff\nPPid:\t4242\nUid:\t1000\t1000\t1000\t1000\n")
            .unwrap();
        let children = adopted_children(&proc, 4242, 1000);
        std::fs::remove_dir_all(proc).unwrap();
        assert_eq!(children, [1234]);
    }

    #[test]
    fn reads_status_fields() {
        let status = "Name:\tgpg-agent\nPPid:\t4242\nUid:\t1000\t1000\t1000\t1000\nGid:\t1000\n";
        assert_eq!(status_field(status, "PPid:"), Some(4242));
        assert_eq!(status_field(status, "Uid:"), Some(1000));
        assert_eq!(status_field(status, "Missing:"), None);
    }
}
