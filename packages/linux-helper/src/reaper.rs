use std::collections::BTreeMap;
use std::io;
use std::os::fd::{AsFd, AsRawFd, OwnedFd};
use std::os::unix::process::ExitStatusExt;
use std::path::Path;
use std::process::{Child, Command, ExitStatus};
use std::sync::Mutex;

use crate::constants::{ORPHAN_ROUND_DELAY, ORPHAN_ROUNDS};
use crate::sys;

const START_TIME_AFTER_SESSION: usize = 15;

struct Children {
    starting: usize,
    owned: BTreeMap<u32, usize>,
    zombies: BTreeMap<u32, OwnedFd>,
}

static CHILDREN: Mutex<Children> =
    Mutex::new(Children { starting: 0, owned: BTreeMap::new(), zombies: BTreeMap::new() });

impl Children {
    fn reap_adopted(&mut self) {
        if self.starting != 0 {
            return;
        }
        for (pid, pidfd) in std::mem::take(&mut self.zombies) {
            if !self.owned.contains_key(&pid) {
                let _ = wait(libc::P_PIDFD, pidfd.as_raw_fd() as libc::id_t, libc::WEXITED | libc::WNOHANG);
            }
        }
    }
}

pub(crate) struct DirectChild(u32);

impl Drop for DirectChild {
    fn drop(&mut self) {
        let mut children = CHILDREN.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(count) = children.owned.get_mut(&self.0) {
            *count -= 1;
            if *count == 0 {
                children.owned.remove(&self.0);
            }
        }
    }
}

pub(crate) fn spawn(command: &mut Command) -> io::Result<(Child, DirectChild)> {
    CHILDREN.lock().unwrap_or_else(|e| e.into_inner()).starting += 1;
    let spawned = command.spawn();
    let mut children = CHILDREN.lock().unwrap_or_else(|e| e.into_inner());
    children.starting -= 1;
    let registered = spawned.map(|child| {
        let pid = child.id();
        *children.owned.entry(pid).or_default() += 1;
        (child, DirectChild(pid))
    });
    children.reap_adopted();
    registered
}

pub fn become_subreaper() -> io::Result<()> {
    if unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(crate) fn wait_for_exit(pid: u32) -> io::Result<ExitStatus> {
    let info = wait(libc::P_PID, pid, libc::WEXITED | libc::WNOWAIT)?;
    let status = unsafe { info.si_status() };
    match info.si_code {
        libc::CLD_EXITED => Ok(ExitStatus::from_raw(status << 8)),
        libc::CLD_KILLED => Ok(ExitStatus::from_raw(status)),
        libc::CLD_DUMPED => Ok(ExitStatus::from_raw(status | 0x80)),
        _ => Err(io::Error::other("unexpected child status")),
    }
}

fn wait(kind: libc::idtype_t, id: libc::id_t, flags: libc::c_int) -> io::Result<libc::siginfo_t> {
    let mut status = std::mem::MaybeUninit::<libc::siginfo_t>::zeroed();
    loop {
        if unsafe { libc::waitid(kind, id, status.as_mut_ptr(), flags) } == 0 {
            return Ok(unsafe { status.assume_init() });
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
struct Process {
    pid: u32,
    parent: u32,
    group: u32,
    session: u32,
    started: u64,
    zombie: bool,
}

impl Process {
    fn read(proc_root: &Path, pid: u32) -> Option<Self> {
        let stat = std::fs::read(proc_root.join(pid.to_string()).join("stat")).ok()?;
        let stat = std::str::from_utf8(stat.get(stat.iter().rposition(|&byte| byte == b')')? + 1..)?).ok()?;
        let mut fields = stat.split_whitespace();
        Some(Self {
            pid,
            zombie: fields.next()? == "Z",
            parent: fields.next()?.parse().ok()?,
            group: fields.next()?.parse().ok()?,
            session: fields.next()?.parse().ok()?,
            started: fields.nth(START_TIME_AFTER_SESSION)?.parse().ok()?,
        })
    }
}

struct JobGroup {
    helper: u32,
    pgid: u32,
    uid: u32,
    root_mount: Option<u32>,
}

impl JobGroup {
    fn includes(&self, proc_root: &Path, process: &Process) -> bool {
        if process.pid == self.helper || process.pid == self.pgid || (process.zombie && process.parent != self.helper) {
            return false;
        }

        let dir = proc_root.join(process.pid.to_string());
        let in_group = process.group == self.pgid || process.session == self.pgid;
        let detached_orphan = || {
            process.parent == self.helper
                && self.root_mount.is_some_and(|id| {
                    let id = id.to_string();
                    std::fs::read(dir.join("mountinfo")).is_ok_and(|mountinfo| {
                        mountinfo
                            .split(|&byte| byte == b'\n')
                            .any(|line| line.split(|&byte| byte == b' ').next() == Some(id.as_bytes()))
                    })
                })
        };
        (in_group || detached_orphan())
            && (self.uid == 0
                || std::fs::read(dir.join("status")).is_ok_and(|status| {
                    let status = String::from_utf8_lossy(&status);
                    status_field(&status, "Uid:") == Some(self.uid)
                }))
    }

    fn reap_detached_zombies(&self, proc_root: &Path) -> io::Result<()> {
        let session = unsafe { libc::getsid(0) } as u32;
        let mut zombies = Vec::new();
        for entry in std::fs::read_dir(proc_root)? {
            let entry = entry?;
            let Some(pid) = entry.file_name().to_str().and_then(|value| value.parse().ok()) else {
                continue;
            };
            if let Some(process) = Process::read(proc_root, pid)
                && process.zombie
                && process.parent == self.helper
                && process.pid != self.pgid
                && process.session != session
                && process.session != self.pgid
                && let Ok(pidfd) = sys::pidfd_open(process.pid)
                && Process::read(proc_root, pid).as_ref() == Some(&process)
            {
                zombies.push((pid, pidfd));
            }
        }
        if !zombies.is_empty() {
            let mut children = CHILDREN.lock().unwrap_or_else(|e| e.into_inner());
            children.zombies.extend(zombies);
            children.reap_adopted();
        }
        Ok(())
    }

    fn members(&self, proc_root: &Path) -> io::Result<Vec<Process>> {
        let mut members = Vec::new();
        for entry in std::fs::read_dir(proc_root)? {
            let entry = entry?;
            if let Some(pid) = entry.file_name().to_str().and_then(|value| value.parse().ok())
                && let Some(process) = Process::read(proc_root, pid)
                && self.includes(proc_root, &process)
            {
                members.push(process);
            }
        }
        Ok(members)
    }

    fn still_matches(&self, proc_root: &Path, process: &Process) -> bool {
        Process::read(proc_root, process.pid).is_some_and(|current| {
            current.group == process.group && current.started == process.started && self.includes(proc_root, &current)
        })
    }
}

fn status_field(status: &str, name: &str) -> Option<u32> {
    status.lines().find_map(|line| line.strip_prefix(name)?.split_whitespace().next()?.parse().ok())
}

fn kill_round(job: &JobGroup, proc_root: &Path) -> io::Result<bool> {
    let members = job.members(proc_root)?;
    if members.is_empty() {
        return Ok(true);
    }
    for process in members {
        if let Ok(pidfd) = sys::pidfd_open(process.pid)
            && job.still_matches(proc_root, &process)
        {
            if !process.zombie {
                let _ = sys::pidfd_send_signal(pidfd.as_fd(), libc::SIGKILL);
            }
            let _ = wait(libc::P_PIDFD, pidfd.as_raw_fd() as libc::id_t, libc::WEXITED | libc::WNOHANG);
        }
    }
    Ok(false)
}

fn retry_kills(
    mut round: impl FnMut() -> io::Result<bool>,
    mut sleep: impl FnMut(std::time::Duration),
) -> io::Result<()> {
    for _ in 0..ORPHAN_ROUNDS {
        if matches!(round(), Ok(true)) {
            return Ok(());
        }
        sleep(ORPHAN_ROUND_DELAY);
    }
    if round()? { Ok(()) } else { Err(io::Error::new(io::ErrorKind::TimedOut, "backup processes did not exit")) }
}

pub(crate) struct Pending {
    pub leader: Child,
    pub _registration: DirectChild,
    pub uid: u32,
    pub root_mount: Option<u32>,
    pub _mounts: Vec<OwnedFd>,
}

impl Pending {
    pub fn stopped(&mut self) -> bool {
        let job =
            JobGroup { helper: std::process::id(), pgid: self.leader.id(), uid: self.uid, root_mount: self.root_mount };
        let proc_root = Path::new("/proc");
        if !matches!(kill_round(&job, proc_root), Ok(true)) {
            return false;
        }
        let _ = job.reap_detached_zombies(proc_root);
        self.leader.try_wait().is_ok_and(|status| status.is_some())
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        let _ = self.leader.try_wait();
    }
}

pub(crate) fn kill_job(pgid: u32, uid: u32, root_mount: Option<u32>) -> io::Result<()> {
    let job = JobGroup { helper: std::process::id(), pgid, uid, root_mount };
    let proc_root = Path::new("/proc");
    let result = retry_kills(|| kill_round(&job, proc_root), std::thread::sleep);
    if let Err(error) = job.reap_detached_zombies(proc_root) {
        eprintln!("could not reap detached children: {error}");
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::CommandExt;

    #[test]
    fn retries_end_even_if_signaling_never_works_or_proc_is_unreadable() {
        for unreadable in [false, true] {
            let mut sleeps = 0;
            let result = retry_kills(
                || if unreadable { Err(io::ErrorKind::PermissionDenied.into()) } else { Ok(false) },
                |delay| {
                    assert_eq!(delay, ORPHAN_ROUND_DELAY);
                    sleeps += 1;
                    assert!(sleeps <= ORPHAN_ROUNDS);
                },
            );
            assert_eq!(sleeps, ORPHAN_ROUNDS);
            assert_eq!(
                result.unwrap_err().kind(),
                if unreadable { io::ErrorKind::PermissionDenied } else { io::ErrorKind::TimedOut }
            );
        }
    }

    #[test]
    fn a_final_check_confirms_when_the_last_child_has_exited() {
        let mut calls = 0;
        retry_kills(
            || {
                calls += 1;
                Ok(calls > ORPHAN_ROUNDS)
            },
            |_| {},
        )
        .unwrap();
        assert_eq!(calls, ORPHAN_ROUNDS + 1);
    }

    #[test]
    fn reaps_an_already_dead_detached_orphan_without_consuming_another_leaders_exit() {
        let _children = crate::private_bus::CHILD_PROCESSES.lock().unwrap_or_else(|error| error.into_inner());
        let mut previous = 0;
        assert_eq!(unsafe { libc::prctl(libc::PR_GET_CHILD_SUBREAPER, &raw mut previous, 0, 0, 0) }, 0);
        become_subreaper().unwrap();
        let (mut other, _registration) = spawn(Command::new("setsid").args(["/bin/sh", "-c", "exit 19"])).unwrap();
        let status = wait_for_exit(other.id()).unwrap();
        assert_eq!(status.code(), Some(19));
        let (mut leader, _leader) = spawn(
            Command::new("setsid")
                .args([
                    "/bin/sh",
                    "-c",
                    r#"setsid /bin/sh -c 'while kill -0 "$1" 2>/dev/null; do sleep 0.01; done' sh "$$" & echo $!"#,
                ])
                .stdout(std::process::Stdio::piped()),
        )
        .unwrap();
        let mut line = String::new();
        std::io::BufRead::read_line(&mut std::io::BufReader::new(leader.stdout.take().unwrap()), &mut line).unwrap();
        let orphan: u32 = line.trim().parse().unwrap();
        let leader_id = leader.id();
        assert!(leader.wait().unwrap().success());
        wait_for_exit(orphan).unwrap();
        assert_eq!(unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, previous, 0, 0, 0) }, 0);
        let zombie = Process::read(Path::new("/proc"), orphan).unwrap();
        assert!(zombie.zombie);
        assert_eq!(zombie.parent, std::process::id());
        assert_eq!(zombie.session, orphan);
        let job =
            JobGroup { helper: std::process::id(), pgid: leader_id, uid: unsafe { libc::getuid() }, root_mount: None };
        job.reap_detached_zombies(Path::new("/proc")).unwrap();
        assert_eq!(wait_for_exit(orphan).unwrap_err().raw_os_error(), Some(libc::ECHILD));
        assert_eq!(other.wait().unwrap(), status);
    }

    #[test]
    fn kills_the_group_and_reaps_its_zombies_while_leaving_a_sibling_running() {
        let _children = crate::private_bus::CHILD_PROCESSES.lock().unwrap_or_else(|error| error.into_inner());
        let mut leader = std::process::Command::new("/bin/sleep").arg("60").process_group(0).spawn().unwrap();
        let mut zombie =
            std::process::Command::new("/bin/true").process_group(leader.id() as libc::pid_t).spawn().unwrap();
        let mut member = std::process::Command::new("/bin/sleep")
            .arg("60")
            .process_group(leader.id() as libc::pid_t)
            .spawn()
            .unwrap();
        let mut sibling = std::process::Command::new("/bin/sleep").arg("60").spawn().unwrap();
        leader.kill().unwrap();
        let leader_status = wait_for_exit(leader.id()).unwrap();
        assert_eq!(leader_status.signal(), Some(libc::SIGKILL));
        wait_for_exit(zombie.id()).unwrap();

        let uid = unsafe { libc::getuid() };
        kill_job(leader.id(), uid, None).unwrap();
        let sibling_status = sibling.try_wait().unwrap();
        let _ = sibling.kill();
        sibling.wait().unwrap();
        assert!(sibling_status.is_none());
        assert_eq!(zombie.wait().unwrap_err().raw_os_error(), Some(libc::ECHILD));
        assert_eq!(member.wait().unwrap_err().raw_os_error(), Some(libc::ECHILD));
        kill_job(leader.id(), uid, None).unwrap();
        assert_eq!(leader.wait().unwrap(), leader_status);
    }

    struct FakeProc(std::path::PathBuf);

    impl FakeProc {
        fn new() -> Self {
            let proc =
                std::env::temp_dir().join(format!("futo-helper-reaper-{}", crate::journal::new_job_id().unwrap()));
            std::fs::create_dir(&proc).unwrap();
            Self(proc)
        }

        fn add(&self, pid: u32, parent: u32, group: u32, uid: u32, started: u64, mount: u32) {
            let dir = self.0.join(pid.to_string());
            std::fs::create_dir_all(&dir).unwrap();
            let fields = format!(" S {parent} {group} {group} {}{started}\n", "0 ".repeat(START_TIME_AFTER_SESSION));
            let stat = [format!("{pid} (").as_bytes(), b"child ) \xff)", fields.as_bytes()].concat();
            std::fs::write(dir.join("stat"), stat).unwrap();
            let status =
                [b"Name:\tchild\xff\n".as_slice(), format!("Uid:\t{uid}\t{uid}\t{uid}\t{uid}\n").as_bytes()].concat();
            std::fs::write(dir.join("status"), status).unwrap();
            std::fs::write(dir.join("mountinfo"), format!("{mount} 1 0:1 / / rw - tmpfs tmpfs rw\n")).unwrap();
        }
    }

    impl Drop for FakeProc {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn selects_only_the_jobs_processes_and_adopted_orphans() {
        let proc = FakeProc::new();
        let helper = 100;
        let pgid = 200;
        proc.add(helper, 1, 100, 1000, 1, 10);
        proc.add(pgid, helper, pgid, 1000, 2, 20);
        proc.add(201, pgid, pgid, 1000, 3, 20);
        proc.add(202, helper, pgid, 1000, 4, 20);
        proc.add(203, helper, 203, 1000, 5, 20);
        proc.add(204, helper, pgid, 2000, 6, 20);
        proc.add(300, helper, 300, 1000, 7, 30);
        proc.add(301, helper, 100, 1000, 8, 10);
        proc.add(302, 1, 302, 1000, 9, 40);
        for (uid, expected) in [(1000, &[201, 202, 203][..]), (0, &[201, 202, 203, 204][..])] {
            let job = JobGroup { helper, pgid, uid, root_mount: Some(20) };
            let mut members: Vec<_> = job.members(&proc.0).unwrap().into_iter().map(|process| process.pid).collect();
            members.sort_unstable();
            assert_eq!(members, expected);
        }
    }

    #[test]
    fn rejects_a_reused_pid_before_signaling() {
        let proc = FakeProc::new();
        let job = JobGroup { helper: 100, pgid: 200, uid: 1000, root_mount: Some(20) };
        proc.add(201, 100, 200, 1000, 1, 20);
        let candidate = job.members(&proc.0).unwrap().pop().unwrap();
        assert!(job.still_matches(&proc.0, &candidate));

        proc.add(201, 100, 200, 1000, 2, 20);
        assert!(!job.still_matches(&proc.0, &candidate));
        proc.add(201, 100, 201, 1000, 2, 30);
        assert!(!job.still_matches(&proc.0, &candidate));
        assert!(job.members(&proc.0).unwrap().is_empty());
    }
}
