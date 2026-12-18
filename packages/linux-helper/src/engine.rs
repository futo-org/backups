use std::collections::{HashMap, HashSet};
use std::io;
use std::os::fd::{AsFd, AsRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::caller::{self, CallerProcess};
use crate::constants::{CLEANUP_ATTEMPTS, CLEANUP_RETRY_DELAY, MAX_SNAPSHOTS_PER_JOB, MAX_SNAPSHOTS_TOTAL};
use crate::inspect::HostInspector;
use crate::journal::{Cleaned, Item, Journal, JournalStore, PendingUnit, Remover, clean_items, new_job_id};
use crate::model::NotSnapshotted;
use crate::mountinfo::{MountTable, depth};
use crate::namespace::{self, Credentials, Launch, Spec};
use crate::plan::{self, Outcome, Plan, Row};
use crate::resolve::{self, Resolved, Unresolved};
use crate::snapshot::{self, HostRemover, JournalSink};
use crate::{config, kernel, sys, validate};

#[derive(Debug)]
pub enum StartError {
    InvalidArgs(String),
    Unsupported(String),
    Failed(String),
}

impl std::fmt::Display for StartError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StartError::InvalidArgs(message) | StartError::Unsupported(message) | StartError::Failed(message) => {
                formatter.write_str(message)
            }
        }
    }
}

pub struct Request {
    pub credentials: Credentials,
    pub caller: Option<CallerProcess>,
    pub folders: Vec<OwnedFd>,
    pub writable: Vec<OwnedFd>,
    pub stdout: OwnedFd,
    pub stderr: OwnedFd,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
}

pub(crate) struct PreparedStart {
    request: Request,
    env: std::collections::BTreeMap<String, String>,
    plan: Plan,
    writable: Vec<Resolved>,
}

pub struct Job {
    pub id: String,
    pub uid: u32,
    pub pid: u32,
    pub pidfd: OwnedFd,
    pub exit: tokio::sync::oneshot::Receiver<io::Result<ExitStatus>>,
    pub rows: Vec<Row>,
    reserved: usize,
}

impl Job {
    pub fn pgid(&self) -> u32 {
        self.pid
    }

    pub fn wait_blocking(&mut self) -> io::Result<ExitStatus> {
        let (_sender, placeholder) = tokio::sync::oneshot::channel();
        std::mem::replace(&mut self.exit, placeholder).blocking_recv().map_err(io::Error::other)?
    }
}

pub struct Launched {
    engine: Arc<Engine>,
    job: Option<Job>,
}

impl Launched {
    pub fn new(engine: Arc<Engine>, job: Job) -> Self {
        Self { engine, job: Some(job) }
    }

    pub fn job(&self) -> &Job {
        self.job.as_ref().expect("a launched job is held until it is handed off")
    }

    pub fn hand_off(mut self) -> Job {
        self.job.take().expect("a launched job is handed off once")
    }
}

impl Drop for Launched {
    fn drop(&mut self) {
        let Some(mut job) = self.job.take() else {
            return;
        };
        eprintln!("backup {} lost its watcher; stopping it", job.id);
        namespace::signal(&job.pidfd, libc::SIGKILL);
        let engine = self.engine.clone();
        let abandon = move || {
            let _ = job.wait_blocking();
            for problem in engine.finish(&job).problems {
                eprintln!("backup {}: {problem}", job.id);
            }
        };
        if let Err(error) = std::thread::Builder::new().name("abandon".into()).spawn(abandon) {
            eprintln!("could not clean up an abandoned backup: {error}");
        }
    }
}

pub struct Engine {
    journal: Mutex<(JournalStore, Journal)>,
    staging_root: PathBuf,
    restic: PathBuf,
    snapshots_in_use: Mutex<usize>,
    active: Mutex<HashMap<String, u32>>,
    cleaning: Mutex<HashSet<String>>,
    deferred: Arc<Mutex<HashMap<String, crate::reaper::Pending>>>,
    unreadable: Option<String>,
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct CleaningJob<'a> {
    jobs: &'a Mutex<HashSet<String>>,
    id: &'a str,
}

impl Drop for CleaningJob<'_> {
    fn drop(&mut self) {
        locked(self.jobs).remove(self.id);
    }
}

impl JournalSink for Engine {
    fn record(&self, job: &str, item: Item) -> io::Result<()> {
        let uid = locked(&self.active).get(job).copied().ok_or_else(|| io::Error::other("job is not active"))?;
        let mut guard = locked(&self.journal);
        let (store, journal) = &mut *guard;
        journal.add(job, Some(uid), item.clone());
        store.save(journal).inspect_err(|_| journal.remove(job, &item))
    }

    fn replace(&self, job: &str, item: &Item, replacement: Item) -> io::Result<()> {
        self.replace_items(job, item, &[replacement])
    }
}

impl Engine {
    pub fn open(state_dir: &Path, runtime_dir: &Path, restic: PathBuf, wait: Duration) -> io::Result<Option<Engine>> {
        sys::ensure_root_only_dir(state_dir)?;
        sys::ensure_root_only_dir(runtime_dir)?;
        Self::open_journal(state_dir, runtime_dir, restic, wait)
    }

    #[cfg(test)]
    pub(crate) fn open_for_test(state_dir: &Path, runtime_dir: &Path) -> io::Result<Self> {
        std::fs::create_dir_all(runtime_dir)?;
        Self::open_journal(state_dir, runtime_dir, "/bin/false".into(), Duration::from_secs(1))?
            .ok_or_else(|| io::Error::other("the test journal is locked"))
    }

    fn open_journal(state_dir: &Path, runtime_dir: &Path, restic: PathBuf, wait: Duration) -> io::Result<Option<Self>> {
        let Some(store) = JournalStore::open(state_dir, wait)? else {
            return Ok(None);
        };
        let (journal, unreadable) = match store.load() {
            Ok(journal) => (journal, None),
            Err(error) if error.kind() == io::ErrorKind::InvalidData => {
                eprintln!("{error}");
                (Journal::default(), Some(error.to_string()))
            }
            Err(error) => return Err(error),
        };
        Ok(Some(Engine {
            journal: Mutex::new((store, journal)),
            staging_root: runtime_dir.to_path_buf(),
            restic,
            snapshots_in_use: Mutex::new(0),
            active: Mutex::new(HashMap::new()),
            cleaning: Mutex::default(),
            deferred: Arc::default(),
            unreadable,
        }))
    }

    pub fn open_default(wait: Duration) -> io::Result<Option<Engine>> {
        let state =
            std::env::var_os("STATE_DIRECTORY").map_or_else(|| crate::constants::STATE_DIR.into(), PathBuf::from);
        let runtime =
            std::env::var_os("RUNTIME_DIRECTORY").map_or_else(|| crate::constants::RUNTIME_DIR.into(), PathBuf::from);
        Self::open(&state, &runtime, config::restic_path(), wait)
    }

    pub fn probe(&self, folders: &[OwnedFd], caller: Option<Credentials>) -> Vec<Row> {
        let resolved: Vec<_> = folders.iter().map(resolve::resolve).collect();
        let plan = Self::plan(&resolved, caller);
        plan::rows(&plan, &plan.predict(), &[])
    }

    fn plan(resolved: &[Result<Resolved, Unresolved>], caller: Option<Credentials>) -> Plan {
        let table = MountTable::read().unwrap_or_default();
        plan::build(&resolve::folder_inputs(resolved), &table, &HostInspector::new(caller))
    }

    pub fn start(&self, request: Request) -> Result<Job, StartError> {
        self.start_prepared(self.prepare_start(request)?)
    }

    pub(crate) fn prepare_start(&self, request: Request) -> Result<PreparedStart, StartError> {
        let uid = request.credentials.uid;
        validate::counts(request.folders.len(), request.writable.len()).map_err(StartError::InvalidArgs)?;
        validate::args(&request.args).map_err(StartError::InvalidArgs)?;
        let env = validate::restic_env(&request.env).map_err(StartError::InvalidArgs)?;
        if let Some(missing) = kernel::missing() {
            return Err(StartError::Unsupported(format!("disk snapshots need a newer kernel ({missing})")));
        }
        config::check_executable(&self.restic).map_err(StartError::Unsupported)?;
        if let Some(problem) = &self.unreadable {
            return Err(StartError::Unsupported(problem.clone()));
        }

        let view = match &request.caller {
            Some(process) => Some(caller::view(process, uid).map_err(StartError::Unsupported)?),
            None => None,
        };
        let resolved: Vec<_> = request.folders.iter().map(resolve::resolve).collect();
        let writable =
            request.writable.iter().map(resolve::resolve).collect::<Result<Vec<_>, _>>().map_err(|problem| {
                StartError::InvalidArgs(format!("writable path {}: {}", problem.path.display(), problem.detail))
            })?;
        let table = MountTable::read().map_err(|error| StartError::Failed(error.to_string()))?;
        for (fd, resolved) in request.writable.iter().zip(&writable) {
            let read_only = match &view {
                Some(view) => view.read_only(&resolved.path, resolved.identity),
                None => sys::read_only_mount(fd.as_fd()).map_err(|error| error.to_string()),
            }
            .map_err(StartError::InvalidArgs)?;
            let problem = if read_only {
                Some("is on a read-only mount")
            } else if !table.visible_submounts(resolved.mount_id, &resolved.path).is_empty() {
                Some("has mounts below it")
            } else if resolved.path.starts_with(&self.staging_root) || self.staging_root.starts_with(&resolved.path) {
                Some("overlaps the helper's staging directory")
            } else {
                None
            };
            if let Some(problem) = problem {
                return Err(StartError::InvalidArgs(format!("writable path {} {problem}", resolved.path.display())));
            }
        }
        let plan = Self::plan(&resolved, (uid != 0).then(|| request.credentials.clone()));
        if let Some(path) = writable.iter().map(|resolved| &resolved.path).find(|path| {
            plan.entries.iter().any(|entry| entry.path.starts_with(path))
                || resolved.iter().flatten().any(|folder| folder.path.starts_with(path))
        }) {
            return Err(StartError::InvalidArgs(format!("writable path {} contains a folder", path.display())));
        }

        Ok(PreparedStart { request, env, plan, writable })
    }

    pub(crate) fn start_prepared(&self, prepared: PreparedStart) -> Result<Job, StartError> {
        let PreparedStart { request, env, plan, writable } = prepared;
        let uid = request.credentials.uid;
        let job_id = new_job_id().map_err(|error| StartError::Failed(error.to_string()))?;
        locked(&self.active).insert(job_id.clone(), uid);
        let reserved = self.reserve(plan.snapshot_units());
        let prepared = snapshot::prepare(&plan, &job_id, &self.staging_root, reserved, self);
        let launched = self.launch(&job_id, &plan, &prepared, &writable, request, env);
        drop(prepared);
        let (started, failures) = match launched {
            Ok(launched) => launched,
            Err(error) => {
                for problem in self.wind_down(&job_id, reserved).problems {
                    eprintln!("job {job_id}: {problem}");
                }
                return Err(error);
            }
        };

        Ok(Job {
            rows: plan::rows(&plan, &started.outcomes[..plan.entries.len()], &failures),
            id: job_id,
            uid,
            pid: started.pid,
            pidfd: started.pidfd,
            exit: started.exit,
            reserved,
        })
    }

    fn launch(
        &self,
        job_id: &str,
        plan: &Plan,
        prepared: &snapshot::Prepared,
        writable: &[Resolved],
        request: Request,
        env: std::collections::BTreeMap<String, String>,
    ) -> Result<(namespace::Started, Vec<Option<NotSnapshotted>>), StartError> {
        let failed = |error: io::Error| StartError::Failed(error.to_string());
        let mut specs = Vec::with_capacity(plan.entries.len() + writable.len());
        for (index, entry) in plan.entries.iter().enumerate() {
            let parent = entry.parent.map(|parent| (parent, plan.entries[parent].path.as_path()));
            let mut spec = Spec::new(&entry.path, parent, entry.identity).map_err(failed)?;
            spec.primary = prepared.primary[index].as_ref().map_or(-1, AsRawFd::as_raw_fd);
            spec.fallback = prepared.fallback[index].as_ref().map_or(-1, AsRawFd::as_raw_fd);
            specs.push(spec);
        }
        let entry_paths: Vec<&Path> = plan.entries.iter().map(|entry| entry.path.as_path()).collect();
        let writable_paths: Vec<&Path> = writable.iter().map(|resolved| resolved.path.as_path()).collect();
        let mut writable_trees = Vec::with_capacity(writable.len());
        for (index, parent) in writable_binds(&entry_paths, &writable_paths) {
            let resolved = &writable[index];
            let tree = snapshot::writable_tree(resolved).map_err(failed)?;
            let mut spec = Spec::new(&resolved.path, parent, Some(resolved.identity)).map_err(failed)?;
            spec.primary = tree.as_raw_fd();
            spec.writable = true;
            specs.push(spec);
            writable_trees.push(tree);
        }

        let mask = if plan.entries.iter().any(|entry| entry.parent.is_some()) {
            let staging = self.staging_root.join(job_id);
            sys::mkdir_private(&staging).map_err(failed)?;
            Some(snapshot::mask_tree(&staging.join("mask")).map_err(StartError::Failed)?)
        } else {
            None
        };
        let deferred = self.deferred.clone();
        let id = job_id.to_owned();
        let started = namespace::start_guarded(
            Launch {
                runtime: self.staging_root.clone(),
                mask,
                program: self.restic.clone(),
                args: request.args,
                env,
                stdout: request.stdout,
                stderr: request.stderr,
                credentials: request.credentials,
                specs,
            },
            move |pending| {
                locked(&deferred).insert(id, pending);
            },
        )
        .map_err(|error| StartError::Failed(format!("could not start the backup namespace: {error}")))?;
        drop(writable_trees);

        let failures = (0..plan.entries.len())
            .map(|index| {
                prepared.failures[index].clone().or_else(|| {
                    let lost = prepared.primary[index].is_some() && started.outcomes[index] != Outcome::Primary;
                    lost.then(|| {
                        let error = io::Error::from_raw_os_error(started.errnos[index]);
                        NotSnapshotted::error(format!("could not mount the snapshot: {error}"))
                    })
                })
            })
            .collect();
        Ok((started, failures))
    }

    fn reserve(&self, wanted: usize) -> usize {
        let active = locked(&self.active);
        let leftovers = locked(&self.journal).1.items_outside(&active);
        let mut in_use = locked(&self.snapshots_in_use);
        let granted = grant(wanted, *in_use + leftovers);
        *in_use += granted;
        granted
    }

    fn release(&self, count: usize) {
        let mut in_use = locked(&self.snapshots_in_use);
        *in_use = in_use.saturating_sub(count);
    }

    pub fn finish(&self, job: &Job) -> Cleaned {
        self.wind_down(&job.id, job.reserved)
    }

    fn wind_down(&self, job: &str, reserved: usize) -> Cleaned {
        let mut cleaned = Cleaned::default();
        let cleaning = self.claim_cleanup(job).expect("an active job owns its cleanup");
        let remover = HostRemover { staging_root: self.staging_root.clone() };
        let mut delay = CLEANUP_RETRY_DELAY;
        for attempt in 1..=CLEANUP_ATTEMPTS {
            let pass = self.clean_job(&cleaning, &remover);
            cleaned.removed += pass.removed;
            if pass.problems.is_empty() || attempt == CLEANUP_ATTEMPTS {
                cleaned.problems.extend(pass.problems);
                cleaned.pending = pass.pending;
                break;
            }
            std::thread::sleep(delay);
            delay = (delay * 2).min(Duration::from_secs(4));
        }
        let _ = std::fs::remove_dir(self.staging_root.join(job));
        {
            let mut active = locked(&self.active);
            active.remove(job);
            self.release(reserved);
        }
        cleaned
    }

    fn claim_cleanup<'a>(&'a self, job: &'a str) -> Option<CleaningJob<'a>> {
        if !locked(&self.cleaning).insert(job.into()) {
            return None;
        }
        Some(CleaningJob { jobs: &self.cleaning, id: job })
    }

    fn replace_items(&self, job: &str, item: &Item, replacements: &[Item]) -> io::Result<()> {
        let mut guard = locked(&self.journal);
        let (store, journal) = &mut *guard;
        store.replace(journal, job, item, replacements)
    }

    fn clean_job(&self, cleaning: &CleaningJob<'_>, remover: &dyn Remover) -> Cleaned {
        let job = cleaning.id;
        let pending = locked(&self.deferred).remove(job);
        if let Some(mut processes) = pending
            && !processes.stopped()
        {
            locked(&self.deferred).insert(job.into(), processes);
            return Cleaned {
                pending: self.pending_for_job(job, "waiting for backup processes to exit"),
                ..Cleaned::default()
            };
        }
        let items = locked(&self.journal).1.items(job);
        clean_items(job, &items, remover, |item, replacements| self.replace_items(job, item, replacements))
    }

    fn leftover_jobs(&self) -> Vec<String> {
        let active = locked(&self.active);
        let mut jobs = locked(&self.journal).1.job_ids();
        for job in locked(&self.deferred).keys() {
            if !jobs.contains(job) {
                jobs.push(job.clone());
            }
        }
        jobs.retain(|job| !active.contains_key(job));
        jobs
    }

    pub fn clean_all(&self) -> Cleaned {
        let mut cleaned = Cleaned::default();
        if let Some(problem) = &self.unreadable {
            cleaned.problems.push(problem.clone());
        }
        let remover = HostRemover { staging_root: self.staging_root.clone() };
        for job in self.leftover_jobs() {
            let Some(cleaning) = self.claim_cleanup(&job) else {
                cleaned.skipped_jobs += 1;
                continue;
            };
            cleaned.merge(self.clean_job(&cleaning, &remover));
            let _ = std::fs::remove_dir(self.staging_root.join(&job));
        }
        cleaned
    }

    pub fn is_active(&self, job: &str) -> bool {
        locked(&self.active).contains_key(job)
    }

    pub fn has_leftovers(&self) -> bool {
        !self.leftover_jobs().is_empty()
    }

    pub fn leftovers(&self, uid: u32) -> Vec<String> {
        let active = locked(&self.active);
        locked(&self.journal)
            .1
            .jobs
            .iter()
            .filter(|record| record.uid == Some(uid) && !active.contains_key(&record.job))
            .flat_map(|record| record.items.iter().map(|item| item.path(&record.job)))
            .collect()
    }

    pub fn pending_for_job(&self, job: &str, reason: &str) -> Vec<PendingUnit> {
        locked(&self.journal)
            .1
            .items(job)
            .iter()
            .map(|item| PendingUnit { path: item.path(job), reason: reason.into() })
            .collect()
    }

    pub fn snapshots_off(&self) -> Option<&str> {
        self.unreadable.as_deref()
    }
}

fn grant(wanted: usize, in_use: usize) -> usize {
    wanted.min(MAX_SNAPSHOTS_PER_JOB).min(MAX_SNAPSHOTS_TOTAL.saturating_sub(in_use))
}

fn writable_binds<'a>(entries: &[&'a Path], writable: &[&'a Path]) -> Vec<(usize, Option<(usize, &'a Path)>)> {
    let mut order: Vec<usize> = (0..writable.len()).collect();
    order.sort_by(|&a, &b| depth(writable[a]).cmp(&depth(writable[b])).then_with(|| writable[a].cmp(writable[b])));
    order.dedup_by(|later, earlier| writable[*later] == writable[*earlier]);
    let mut bound = entries.to_vec();
    order
        .into_iter()
        .map(|index| {
            let path = writable[index];
            let parent = (0..bound.len())
                .filter(|&candidate| path.starts_with(bound[candidate]))
                .max_by_key(|&candidate| depth(bound[candidate]))
                .map(|candidate| (candidate, bound[candidate]));
            bound.push(path);
            (index, parent)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::{Removal, Remover};

    struct Answer(Result<Removal, String>);

    impl Remover for Answer {
        fn remove(&self, _job: &str, _item: &Item) -> Result<Removal, String> {
            self.0.clone()
        }
    }

    fn item(name: usize) -> Item {
        Item::Btrfs { fsid: "ab".repeat(16), device: "/dev/vda3".into(), name: name.to_string() }
    }

    #[test]
    fn delayed_reaping_keeps_the_journal_until_a_retry_confirms_the_process_group_is_empty() {
        use std::os::unix::process::CommandExt;
        use std::process::Command;

        let _children = crate::private_bus::CHILD_PROCESSES.lock().unwrap_or_else(|error| error.into_inner());
        let id = new_job_id().unwrap();
        let dir = std::env::temp_dir().join(format!("futo-helper-deferred-{id}"));
        std::fs::create_dir(&dir).unwrap();
        let engine = Engine::open_for_test(&dir, &dir.join("run")).unwrap();
        locked(&engine.active).insert(id.clone(), 1000);
        engine.record(&id, item(1)).unwrap();
        let (mut leader, registration) =
            crate::reaper::spawn(Command::new("/bin/sleep").arg("60").process_group(0)).unwrap();
        let mut member =
            Command::new("/bin/sleep").arg("60").process_group(leader.id() as libc::pid_t).spawn().unwrap();
        leader.kill().unwrap();
        crate::reaper::wait_for_exit(leader.id()).unwrap();
        locked(&engine.deferred).insert(
            id.clone(),
            crate::reaper::Pending {
                leader,
                _registration: registration,
                uid: unsafe { libc::getuid() },
                root_mount: None,
                _mounts: Vec::new(),
            },
        );
        let result = engine.wind_down(&id, 0);
        assert_eq!(result.removed, 0);
        assert_eq!(result.pending[0].path, item(1).path(&id));
        assert_eq!(engine.leftovers(1000), [item(1).path(&id)]);
        assert!(engine.has_leftovers());
        match member.wait() {
            Ok(status) => assert!(!status.success()),
            Err(error) => assert_eq!(error.raw_os_error(), Some(libc::ECHILD)),
        }
        let cleaning = engine.claim_cleanup(&id).unwrap();
        let result = engine.clean_job(&cleaning, &Answer(Ok(Removal::Removed)));
        assert_eq!(result.removed, 1);
        assert!(!engine.has_leftovers());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn leftovers_are_scoped_to_the_owner_and_exclude_active_and_legacy_jobs() {
        let dir = std::env::temp_dir().join(format!("futo-helper-leftovers-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let job = |id| format!("{id:016x}");
        {
            let store = JournalStore::open(&dir, Duration::ZERO).unwrap().unwrap();
            let mut journal = Journal::default();
            journal.add(&job(1), Some(1000), item(1));
            journal.add(&job(2), Some(2000), item(2));
            journal.add(&job(3), None, item(3));
            store.save(&journal).unwrap();
        }

        let engine = Engine::open_for_test(&dir, &dir.join("run")).unwrap();
        locked(&engine.active).insert(job(4), 1000);
        engine.record(&job(4), item(4)).unwrap();

        assert_eq!(engine.leftovers(1000), [item(1).path(&job(1))]);
        assert_eq!(engine.leftovers(2000), [item(2).path(&job(2))]);
        assert!(engine.leftovers(0).is_empty());
        assert!(engine.has_leftovers());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_blocked_leftover_cleanup_does_not_block_an_active_jobs_cleanup() {
        use std::sync::mpsc;

        struct SlowRemover {
            entered: mpsc::Sender<()>,
            release: mpsc::Receiver<()>,
        }

        impl Remover for SlowRemover {
            fn remove(&self, _job: &str, _item: &Item) -> Result<Removal, String> {
                self.entered.send(()).unwrap();
                self.release.recv_timeout(Duration::from_secs(5)).unwrap();
                Ok(Removal::Removed)
            }
        }

        let dir = std::env::temp_dir().join(format!("futo-helper-concurrent-cleanup-{}", new_job_id().unwrap()));
        std::fs::create_dir(&dir).unwrap();
        let engine = Engine::open_for_test(&dir, &dir.join("run")).unwrap();
        let leftover = "0123456789abcdef";
        let active = "fedcba9876543210";
        for (job, uid) in [(leftover, 1000), (active, 2000)] {
            locked(&engine.active).insert(job.into(), uid);
            engine.record(job, item(1)).unwrap();
        }
        locked(&engine.active).remove(leftover);

        std::thread::scope(|scope| {
            let (entered, started) = mpsc::channel();
            let (release, wait) = mpsc::channel();
            let (completed, result) = mpsc::channel();
            let engine = &engine;
            let slow = scope.spawn(move || {
                let cleaning = engine.claim_cleanup(leftover).unwrap();
                engine.clean_job(&cleaning, &SlowRemover { entered, release: wait })
            });
            started.recv_timeout(Duration::from_secs(5)).unwrap();
            scope.spawn(move || {
                assert_eq!(engine.clean_all(), Cleaned { skipped_jobs: 1, ..Cleaned::default() });
                let cleaning = engine.claim_cleanup(active).unwrap();
                let cleaned = engine.clean_job(&cleaning, &Answer(Ok(Removal::Removed)));
                completed.send(cleaned).unwrap();
            });

            let cleaned = result.recv_timeout(Duration::from_secs(2));
            release.send(()).unwrap();
            assert_eq!(cleaned.unwrap().removed, 1);
            assert_eq!(slow.join().unwrap().removed, 1);
        });

        assert!(locked(&engine.journal).1.jobs.is_empty());
        drop(engine);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn grants_stop_at_the_total_once_failed_removals_pile_up() {
        let mut journal = Journal::default();
        let mut grants = Vec::new();
        for round in 0..5 {
            let job = format!("{round:016x}");
            let granted = grant(MAX_SNAPSHOTS_PER_JOB, journal.items_outside(&HashMap::new()));
            grants.push(granted);
            for name in 0..granted {
                journal.add(&job, None, item(name));
            }
            let items = journal.items(&job);
            clean_items(&job, &items, &Answer(Err("busy".into())), |item, _| {
                journal.remove(&job, item);
                Ok(())
            });
        }
        assert_eq!(grants, [64, 64, 64, 64, 0]);

        let job = format!("{:016x}", 0);
        let items = journal.items(&job);
        clean_items(&job, &items, &Answer(Ok(Removal::Removed)), |item, _| {
            journal.remove(&job, item);
            Ok(())
        });
        assert_eq!(grant(MAX_SNAPSHOTS_PER_JOB, journal.items_outside(&HashMap::new())), 64);
    }

    #[test]
    fn writable_paths_bind_once_beneath_the_innermost_bind_holding_them() {
        let alice = Path::new("/home/alice");
        let cache = Path::new("/home/alice/cache");
        let entries = [Path::new("/home"), alice];
        let writable = [
            Path::new("/home/alice/cache/tmp"),
            cache,
            Path::new("/home/alice/cache-tmp"),
            cache,
            Path::new("/var/tmp"),
        ];
        assert_eq!(
            writable_binds(&entries, &writable),
            [(4, None), (1, Some((1, alice))), (2, Some((1, alice))), (0, Some((3, cache)))]
        );
    }

    #[test]
    fn grants_no_more_than_the_job_and_total_limits() {
        assert_eq!(grant(100, 0), 64);
        assert_eq!(grant(64, 250), 6);
        assert_eq!(grant(64, 300), 0);
    }
}
