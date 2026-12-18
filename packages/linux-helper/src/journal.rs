use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::constants::{JOURNAL_FILE, LOCK_FILE};
use crate::{lvm, zfs};

const VERSION: u32 = 1;
const JOB_ID_LENGTH: usize = 16;

#[derive(Serialize, Deserialize, Clone, Debug, Hash, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Item {
    Btrfs {
        fsid: String,
        device: String,
        name: String,
    },
    Zfs {
        snapshot: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snapshot_guid: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pool_guid: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        createtxg: Option<String>,
    },
    Lvm {
        vg: String,
        lv: String,
    },
}

impl Item {
    pub fn matches_convention(&self, job: &str) -> bool {
        match self {
            Item::Btrfs { fsid, name, .. } => {
                fsid.len() == 32
                    && fsid.chars().all(|c| c.is_ascii_hexdigit())
                    && !name.is_empty()
                    && name.len() <= 20
                    && name.chars().all(|c| c.is_ascii_digit())
            }
            Item::Zfs { snapshot, .. } => zfs::is_job_snapshot(snapshot, job),
            Item::Lvm { vg, lv } => {
                let valid = |name: &str| {
                    !name.is_empty()
                        && !name.starts_with('-')
                        && name.chars().all(|c| c.is_ascii_alphanumeric() || "+_.-".contains(c))
                };
                valid(vg) && valid(lv) && lvm::is_job_snapshot(lv, job)
            }
        }
    }

    pub fn path(&self, job: &str) -> String {
        match self {
            Item::Btrfs { fsid, name, .. } => {
                format!("{fsid}:/{}/{job}/{name}", crate::constants::BTRFS_CONTAINER)
            }
            Item::Zfs { snapshot, .. } => snapshot.clone(),
            Item::Lvm { vg, lv } => format!("/dev/{vg}/{lv}"),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct JobRecord {
    pub job: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uid: Option<u32>,
    pub items: Vec<Item>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Journal {
    pub version: u32,
    pub jobs: Vec<JobRecord>,
}

impl Default for Journal {
    fn default() -> Self {
        Self { version: VERSION, jobs: Vec::new() }
    }
}

impl Journal {
    pub fn add(&mut self, job: &str, uid: Option<u32>, item: Item) {
        match self.jobs.iter_mut().find(|record| record.job == job) {
            Some(record) if !record.items.contains(&item) => record.items.push(item),
            Some(_) => {}
            None => self.jobs.push(JobRecord { job: job.to_owned(), uid, items: vec![item] }),
        }
    }

    pub fn remove(&mut self, job: &str, item: &Item) {
        if let Some(record) = self.jobs.iter_mut().find(|record| record.job == job) {
            record.items.retain(|existing| existing != item);
        }
        self.jobs.retain(|record| !record.items.is_empty());
    }

    pub fn items(&self, job: &str) -> Vec<Item> {
        self.jobs.iter().find(|record| record.job == job).map(|record| record.items.clone()).unwrap_or_default()
    }

    pub fn job_ids(&self) -> Vec<String> {
        self.jobs.iter().map(|record| record.job.clone()).collect()
    }

    pub fn items_outside(&self, running: &HashMap<String, u32>) -> usize {
        self.jobs.iter().filter(|record| !running.contains_key(&record.job)).map(|record| record.items.len()).sum()
    }
}

pub fn is_job_id(job: &str) -> bool {
    job.len() == JOB_ID_LENGTH && job.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

pub fn new_job_id() -> io::Result<String> {
    let mut bytes = [0u8; JOB_ID_LENGTH / 2];
    let filled = unsafe { libc::getrandom(bytes.as_mut_ptr().cast(), bytes.len(), 0) };
    if filled != bytes.len() as isize {
        return Err(io::Error::last_os_error());
    }
    Ok(crate::btrfs::hex(&bytes))
}

pub struct JournalStore {
    path: PathBuf,
    _lock: File,
}

impl JournalStore {
    pub fn open(dir: &Path, wait: Duration) -> io::Result<Option<Self>> {
        let lock = OpenOptions::new().create(true).truncate(false).write(true).mode(0o600).open(dir.join(LOCK_FILE))?;
        let deadline = Instant::now() + wait;
        loop {
            if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
                return Ok(Some(Self { path: dir.join(JOURNAL_FILE), _lock: lock }));
            }
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::EWOULDBLOCK) {
                return Err(error);
            }
            if Instant::now() >= deadline {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    pub fn load(&self) -> io::Result<Journal> {
        let text = match std::fs::read(&self.path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Journal::default()),
            result => result?,
        };
        let detail = match serde_json::from_slice::<Journal>(&text) {
            Ok(mut journal) if journal.version == VERSION => {
                journal.jobs.retain(|record| is_job_id(&record.job));
                return Ok(journal);
            }
            Ok(journal) => format!("version {}", journal.version),
            Err(error) => error.to_string(),
        };
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "{} is unreadable ({detail}); disk snapshots are off until it is repaired or removed",
                self.path.display()
            ),
        ))
    }

    pub fn save(&self, journal: &Journal) -> io::Result<()> {
        let temporary = self.path.with_extension("tmp");
        let mut file = OpenOptions::new().create(true).truncate(true).write(true).mode(0o600).open(&temporary)?;
        file.write_all(&serde_json::to_vec_pretty(journal).map_err(io::Error::other)?)?;
        file.sync_all()?;
        std::fs::rename(&temporary, &self.path)?;
        File::open(self.path.parent().unwrap_or(Path::new("/")))?.sync_all()
    }

    pub fn replace(&self, journal: &mut Journal, job: &str, item: &Item, replacements: &[Item]) -> io::Result<()> {
        let mut updated = journal.clone();
        let uid = updated.jobs.iter().find(|record| record.job == job).and_then(|record| record.uid);
        updated.remove(job, item);
        for replacement in replacements {
            updated.add(job, uid, replacement.clone());
        }
        self.save(&updated)?;
        *journal = updated;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Removal {
    Removed,
    Absent,
    Pending(&'static str),
    Relocated(Vec<Item>),
}

pub trait Remover {
    fn remove(&self, job: &str, item: &Item) -> Result<Removal, String>;
}

#[derive(Debug, PartialEq, Eq)]
pub struct PendingUnit {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Cleaned {
    pub removed: u32,
    pub skipped_jobs: usize,
    pub problems: Vec<String>,
    pub pending: Vec<PendingUnit>,
}

impl Cleaned {
    pub fn merge(&mut self, other: Cleaned) {
        self.removed += other.removed;
        self.skipped_jobs += other.skipped_jobs;
        self.problems.extend(other.problems);
        self.pending.extend(other.pending);
    }

    fn defer(&mut self, job: &str, item: &Item, reason: &str, problem: Option<String>) {
        let path = item.path(job);
        if let Some(problem) = problem {
            self.problems.push(format!("{path}: {problem}"));
        }
        self.pending.push(PendingUnit { path, reason: reason.into() });
    }
}

pub fn clean_items(
    job: &str,
    items: &[Item],
    remover: &dyn Remover,
    mut replace: impl FnMut(&Item, &[Item]) -> io::Result<()>,
) -> Cleaned {
    let mut cleaned = Cleaned::default();
    let mut remaining: Vec<_> = items.iter().cloned().map(|item| (item, false)).collect();
    let mut attempted = HashSet::new();
    while let Some((item, relocated)) = remaining.pop() {
        if !attempted.insert(item.clone()) {
            if relocated && !cleaned.pending.iter().any(|unit| unit.path == item.path(job)) {
                cleaned.defer(job, &item, "snapshot moved during cleanup", None);
            }
            continue;
        }
        let result = if is_job_id(job) && item.matches_convention(job) {
            remover.remove(job, &item)
        } else {
            Err("not a helper snapshot".into())
        };
        let replacements = match result {
            Ok(Removal::Removed) => {
                cleaned.removed += 1;
                Vec::new()
            }
            Ok(Removal::Absent) => Vec::new(),
            Ok(Removal::Pending(reason)) => {
                cleaned.defer(job, &item, reason, None);
                continue;
            }
            Ok(Removal::Relocated(items)) if !relocated => items,
            Ok(Removal::Relocated(_)) => {
                cleaned.defer(
                    job,
                    &item,
                    "snapshot moved during cleanup",
                    Some("snapshot moved during cleanup".into()),
                );
                continue;
            }
            Err(error) => {
                cleaned.defer(job, &item, "snapshot removal failed", Some(error));
                continue;
            }
        };
        if let Err(error) = replace(&item, &replacements) {
            let reason = "could not save the journal";
            cleaned.defer(job, &item, reason, Some(format!("{reason}: {error}")));
        } else {
            remaining.extend(replacements.into_iter().map(|item| (item, true)));
        }
    }
    cleaned
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const JOB: &str = "0123456789abcdef";

    fn btrfs(name: &str) -> Item {
        Item::Btrfs { fsid: "ab".repeat(16), device: "/dev/vda3".into(), name: name.into() }
    }

    #[test]
    fn checks_the_naming_convention() {
        let cases = [
            (btrfs("0"), true),
            (btrfs("12"), true),
            (btrfs("../x"), false),
            (btrfs(""), false),
            (Item::Btrfs { fsid: "zz".into(), device: "/dev/x".into(), name: "1".into() }, false),
            (
                Item::Zfs {
                    snapshot: format!("tank/home@futo-backups-{JOB}"),
                    snapshot_guid: None,
                    pool_guid: None,
                    createtxg: None,
                },
                true,
            ),
            (
                Item::Zfs {
                    snapshot: "tank/home@keep-me".into(),
                    snapshot_guid: None,
                    pool_guid: None,
                    createtxg: None,
                },
                false,
            ),
            (Item::Lvm { vg: "vg0".into(), lv: format!("home_futo_{JOB}") }, true),
            (Item::Lvm { vg: "vg0".into(), lv: "home".into() }, false),
            (Item::Lvm { vg: "-x".into(), lv: format!("home_futo_{JOB}") }, false),
        ];
        for (item, expected) in cases {
            assert_eq!(item.matches_convention(JOB), expected, "{item:?}");
        }
    }

    #[test]
    fn validates_job_ids() {
        assert!(is_job_id(JOB));
        assert!(!is_job_id("0123456789ABCDEF"));
        assert!(!is_job_id("0123456789abcde"));
        assert!(!is_job_id("../../etc/passwd!"));
        assert!(is_job_id(&new_job_id().unwrap()));
    }

    #[test]
    fn adds_and_removes_items() {
        let mut journal = Journal::default();
        journal.add(JOB, None, btrfs("0"));
        journal.add(JOB, None, btrfs("1"));
        journal.remove(JOB, &btrfs("0"));
        assert_eq!(journal.items(JOB), vec![btrfs("1")]);
        journal.remove(JOB, &btrfs("1"));
        assert!(journal.jobs.is_empty());
    }

    struct FakeRemover {
        calls: RefCell<Vec<Item>>,
        failing: Option<Item>,
        absent: Option<Item>,
    }

    impl Remover for FakeRemover {
        fn remove(&self, _job: &str, item: &Item) -> Result<Removal, String> {
            self.calls.borrow_mut().push(item.clone());
            if self.failing.as_ref() == Some(item) {
                return Err("busy".into());
            }
            Ok(if self.absent.as_ref() == Some(item) { Removal::Absent } else { Removal::Removed })
        }
    }

    #[test]
    fn removes_only_items_that_match_journal_and_convention() {
        let foreign =
            Item::Zfs { snapshot: "tank/home@keep-me".into(), snapshot_guid: None, pool_guid: None, createtxg: None };
        let busy = Item::Lvm { vg: "vg0".into(), lv: format!("home_futo_{JOB}") };
        let gone = btrfs("2");
        let items = vec![btrfs("0"), foreign.clone(), busy.clone(), gone.clone()];
        let remover =
            FakeRemover { calls: RefCell::new(Vec::new()), failing: Some(busy.clone()), absent: Some(gone.clone()) };
        let mut forgotten = Vec::new();

        let cleaned = clean_items(JOB, &items, &remover, |item, _| {
            forgotten.push(item.clone());
            Ok(())
        });

        assert_eq!(cleaned.removed, 1);
        assert_eq!(cleaned.problems.len(), 2);
        assert!(!remover.calls.borrow().contains(&foreign));
        assert_eq!(forgotten, vec![gone, btrfs("0")]);
    }

    #[test]
    fn refuses_to_clean_jobs_with_invalid_ids() {
        let remover = FakeRemover { calls: RefCell::new(Vec::new()), failing: None, absent: None };
        let cleaned = clean_items("../evil", &[btrfs("0")], &remover, |_, _| Ok(()));
        assert!(remover.calls.borrow().is_empty());
        assert_eq!(cleaned.removed, 0);
    }

    #[test]
    fn persists_and_recovers_the_journal() {
        let dir = std::env::temp_dir().join(format!("futo-helper-journal-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = JournalStore::open(&dir, Duration::ZERO).unwrap().expect("lock is free");
        assert!(JournalStore::open(&dir, Duration::ZERO).unwrap().is_none());
        let mut journal = Journal::default();
        journal.add(JOB, None, btrfs("0"));
        store.save(&journal).unwrap();
        assert_eq!(store.load().unwrap(), journal);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reports_and_keeps_an_item_the_journal_could_not_forget() {
        let dir = std::env::temp_dir().join(format!("futo-helper-unsaved-journal-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = JournalStore::open(&dir, Duration::ZERO).unwrap().expect("lock is free");
        let mut journal = Journal::default();
        journal.add(JOB, None, btrfs("0"));
        store.save(&journal).unwrap();
        let blocker = dir.join(JOURNAL_FILE).with_extension("tmp");
        std::fs::create_dir(&blocker).unwrap();

        let items = journal.items(JOB);
        let remover = FakeRemover { calls: RefCell::new(Vec::new()), failing: None, absent: None };
        let cleaned = clean_items(JOB, &items, &remover, |item, replacements| {
            store.replace(&mut journal, JOB, item, replacements)
        });
        assert_eq!(cleaned.removed, 1);
        assert_eq!(cleaned.problems.len(), 1, "{cleaned:?}");
        assert!(cleaned.problems[0].contains("could not save the journal"), "{cleaned:?}");
        assert_eq!(journal.items(JOB), [btrfs("0")]);
        assert_eq!(store.load().unwrap().items(JOB), [btrfs("0")]);

        std::fs::remove_dir(&blocker).unwrap();
        let remover = FakeRemover { calls: RefCell::new(Vec::new()), failing: None, absent: Some(btrfs("0")) };
        let cleaned = clean_items(JOB, &items, &remover, |item, replacements| {
            store.replace(&mut journal, JOB, item, replacements)
        });
        assert_eq!(cleaned, Cleaned::default());
        assert!(journal.jobs.is_empty());
        assert_eq!(store.load().unwrap(), Journal::default());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn keeps_an_unreadable_journal_in_place() {
        let dir = std::env::temp_dir().join(format!("futo-helper-unreadable-journal-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = JournalStore::open(&dir, Duration::ZERO).unwrap().expect("lock is free");
        let unreadable: [&[u8]; 3] = [
            b"{not json",
            br#"{"version":2,"jobs":[]}"#,
            br#"{"version":1,"jobs":[{"job":"0123456789abcdef","items":[{"kind":"bcachefs"}]}]}"#,
        ];
        for text in unreadable {
            std::fs::write(dir.join(JOURNAL_FILE), text).unwrap();
            assert_eq!(store.load().unwrap_err().kind(), io::ErrorKind::InvalidData);
            assert_eq!(std::fs::read(dir.join(JOURNAL_FILE)).unwrap(), text);
            let mut names: Vec<_> = std::fs::read_dir(&dir)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            assert_eq!(names, [JOURNAL_FILE, LOCK_FILE]);
        }
        std::fs::remove_file(dir.join(JOURNAL_FILE)).unwrap();
        assert_eq!(store.load().unwrap(), Journal::default());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn counts_the_snapshots_of_jobs_that_are_not_running() {
        let other = "fedcba9876543210";
        let mut journal = Journal::default();
        journal.add(JOB, None, btrfs("0"));
        journal.add(JOB, None, btrfs("1"));
        journal.add(other, None, btrfs("0"));
        assert_eq!(journal.items_outside(&HashMap::new()), 3);
        assert_eq!(journal.items_outside(&HashMap::from([(JOB.to_owned(), 1000)])), 1);
    }
}
