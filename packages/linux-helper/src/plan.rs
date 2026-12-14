use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};

use crate::constants::MAX_ENTRIES;
use crate::model::{Identity, Method, NotSnapshotted, Reason, Source};
use crate::mountinfo::{Mount, MountTable, depth};
use crate::zfs;

#[derive(Clone, Debug)]
pub enum FolderInput {
    Resolved { path: PathBuf, identity: Identity, mount_id: u32 },
    Unresolved { path: PathBuf, detail: String },
}

#[derive(Clone, Debug, PartialEq)]
pub struct BtrfsChild {
    pub id: u64,
    pub rel: PathBuf,
    pub readonly: bool,
    pub identity: Result<Identity, String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BtrfsFacts {
    pub fsid: [u8; 16],
    pub subvol: u64,
    pub rel: PathBuf,
    pub quotas: bool,
    pub children: Vec<BtrfsChild>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum BlockFacts {
    Thin { vg: String, lv: String },
    PoolFull { pool: String, percent: f64 },
    Thick,
    EncryptedLogicalVolume,
    Plain,
}

pub trait Inspector {
    fn kernel_supported(&self) -> bool;
    fn swap_devices(&self) -> HashSet<u64>;
    fn identity(&self, path: &Path) -> Result<Identity, String>;
    fn btrfs(&self, path: &Path, identity: Identity) -> Result<BtrfsFacts, String>;
    fn block(&self, mount: &Mount) -> Result<BlockFacts, String>;
    fn reachable(&self, path: &Path) -> bool;
}

#[derive(Clone, Debug, PartialEq)]
pub enum Unit {
    Btrfs { fsid: [u8; 16], device: String, subvol: u64, rel: PathBuf },
    Zfs { dataset: String, rel: PathBuf },
    LvmThin { vg: String, lv: String, fstype: String, rel: PathBuf },
}

/// Entries whose units share a key are served by one snapshot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum UnitKey<'a> {
    Btrfs { fsid: [u8; 16], device: &'a str, subvol: u64 },
    Zfs { dataset: &'a str },
    LvmThin { vg: &'a str, lv: &'a str },
}

impl Unit {
    pub fn key(&self) -> UnitKey<'_> {
        match self {
            Unit::Btrfs { fsid, device, subvol, .. } => UnitKey::Btrfs { fsid: *fsid, device, subvol: *subvol },
            Unit::Zfs { dataset, .. } => UnitKey::Zfs { dataset },
            Unit::LvmThin { vg, lv, .. } => UnitKey::LvmThin { vg, lv },
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    Snapshot(Unit),
    Live(NotSnapshotted),
    Skip(NotSnapshotted),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub folder: usize,
    pub path: PathBuf,
    pub identity: Option<Identity>,
    pub parent: Option<usize>,
    pub filesystem: String,
    pub noexec: bool,
    pub method: Method,
    pub action: Action,
}

impl Entry {
    pub fn is_local(&self) -> bool {
        !matches!(self.action, Action::Skip(_))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum FolderPlan {
    Root { path: PathBuf, entry: usize },
    Inside { path: PathBuf },
    Unresolved { path: PathBuf, problem: NotSnapshotted },
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Plan {
    pub folders: Vec<FolderPlan>,
    pub entries: Vec<Entry>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Outcome {
    Live = 0,
    Primary = 1,
    Fallback = 2,
    Hidden = 3,
}

impl Outcome {
    pub fn from_byte(byte: u8) -> Outcome {
        match byte {
            1 => Outcome::Primary,
            2 => Outcome::Fallback,
            3 => Outcome::Hidden,
            _ => Outcome::Live,
        }
    }
}

pub fn settle(
    parent: Option<Outcome>,
    attach_primary: impl FnOnce() -> bool,
    attach_fallback: impl FnOnce() -> bool,
) -> Outcome {
    let covered = match parent {
        Some(Outcome::Hidden) => return Outcome::Hidden,
        Some(Outcome::Primary | Outcome::Fallback) => true,
        Some(Outcome::Live) | None => false,
    };
    if attach_primary() {
        return Outcome::Primary;
    }
    if !covered {
        return Outcome::Live;
    }
    if attach_fallback() { Outcome::Fallback } else { Outcome::Hidden }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FsClass {
    Btrfs,
    Zfs,
    Network,
    Fuse,
    Virtual,
    Local,
}

fn fs_class(fstype: &str) -> FsClass {
    const NETWORK: &[&str] = &[
        "nfs",
        "nfs4",
        "cifs",
        "smb3",
        "smbfs",
        "ceph",
        "9p",
        "afs",
        "ncpfs",
        "glusterfs",
        "lustre",
        "virtiofs",
        "gfs2",
        "ocfs2",
        "coda",
    ];
    const VIRTUAL: &[&str] = &[
        "tmpfs",
        "ramfs",
        "proc",
        "sysfs",
        "devtmpfs",
        "devpts",
        "cgroup",
        "cgroup2",
        "securityfs",
        "debugfs",
        "tracefs",
        "configfs",
        "fusectl",
        "mqueue",
        "hugetlbfs",
        "bpf",
        "pstore",
        "efivarfs",
        "autofs",
        "binfmt_misc",
        "rpc_pipefs",
        "nsfs",
        "selinuxfs",
    ];
    match fstype {
        "btrfs" => FsClass::Btrfs,
        "zfs" => FsClass::Zfs,
        _ if fstype == "fuse" || fstype == "fuseblk" || fstype.starts_with("fuse.") => FsClass::Fuse,
        _ if NETWORK.contains(&fstype) => FsClass::Network,
        _ if VIRTUAL.contains(&fstype) => FsClass::Virtual,
        _ => FsClass::Local,
    }
}

struct Classified {
    method: Method,
    action: Action,
    children: Vec<(PathBuf, Option<Identity>, Method, Action)>,
}

fn not_snapshotted(top: bool, problem: NotSnapshotted) -> Action {
    if top { Action::Live(problem) } else { Action::Skip(problem) }
}

fn classify(
    path: &Path,
    identity: Option<Identity>,
    mount: &Mount,
    top: bool,
    inspector: &dyn Inspector,
) -> Classified {
    let plain = |method: Method, action: Action| Classified { method, action, children: Vec::new() };
    let live = |method: Method, problem: NotSnapshotted| plain(method, Action::Live(problem));
    let kernel = inspector.kernel_supported();
    let too_old = || NotSnapshotted::new(Reason::KernelTooOld, "the kernel lacks openat2, open_tree or mount_setattr");

    let class = fs_class(&mount.fstype);
    if mount.is_idmapped() && matches!(class, FsClass::Btrfs | FsClass::Zfs | FsClass::Local) {
        let method = match class {
            FsClass::Btrfs => Method::Btrfs,
            FsClass::Zfs => Method::Zfs,
            _ => Method::None,
        };
        return live(method, NotSnapshotted::new(Reason::NoSnapshots, "ID-mapped mount"));
    }
    match class {
        FsClass::Network => {
            plain(Method::None, not_snapshotted(top, NotSnapshotted::new(Reason::Network, "network filesystem")))
        }
        FsClass::Fuse => {
            plain(Method::None, not_snapshotted(top, NotSnapshotted::new(Reason::Fuse, "FUSE filesystem")))
        }
        FsClass::Virtual => plain(
            Method::None,
            not_snapshotted(
                top,
                NotSnapshotted::new(Reason::NoSnapshots, format!("{} is not stored on disk", mount.fstype)),
            ),
        ),
        FsClass::Btrfs => classify_btrfs(path, identity, mount, inspector),
        FsClass::Zfs => {
            let dataset = mount.source.clone();
            let Some(rel) = mount.path_in_filesystem(path) else {
                return live(Method::Zfs, NotSnapshotted::error("path is outside its mount"));
            };
            if dataset.contains('@') {
                return live(Method::Zfs, NotSnapshotted::new(Reason::NoSnapshots, "already a ZFS snapshot"));
            }
            if !zfs::is_dataset_name(&dataset) {
                return live(Method::Zfs, NotSnapshotted::error(format!("unexpected dataset name {dataset:?}")));
            }
            if !kernel {
                return live(Method::Zfs, too_old());
            }
            plain(Method::Zfs, Action::Snapshot(Unit::Zfs { dataset, rel }))
        }
        FsClass::Local => {
            let Some(rel) = mount.path_in_filesystem(path) else {
                return live(Method::None, NotSnapshotted::error("path is outside its mount"));
            };
            match inspector.block(mount) {
                Ok(BlockFacts::Thin { vg, lv }) if kernel => plain(
                    Method::LvmThin,
                    Action::Snapshot(Unit::LvmThin { vg, lv, fstype: mount.fstype.clone(), rel }),
                ),
                Ok(BlockFacts::Thin { .. }) => live(Method::LvmThin, too_old()),
                Ok(BlockFacts::PoolFull { pool, percent }) => live(
                    Method::LvmThin,
                    NotSnapshotted::new(Reason::PoolFull, format!("thin pool {pool} is {percent:.0}% full")),
                ),
                Ok(BlockFacts::Thick) => {
                    live(Method::None, NotSnapshotted::new(Reason::NoSnapshots, "thick LVM volume"))
                }
                Ok(BlockFacts::EncryptedLogicalVolume) => {
                    live(Method::None, NotSnapshotted::new(Reason::LuksInLv, "LUKS inside a logical volume"))
                }
                Ok(BlockFacts::Plain) => live(
                    Method::None,
                    NotSnapshotted::new(Reason::NoSnapshots, format!("{} has no disk snapshots", mount.fstype)),
                ),
                Err(error) => live(Method::None, NotSnapshotted::error(error)),
            }
        }
    }
}

fn classify_btrfs(path: &Path, identity: Option<Identity>, mount: &Mount, inspector: &dyn Inspector) -> Classified {
    let live = |problem: NotSnapshotted| Classified {
        method: Method::Btrfs,
        action: Action::Live(problem),
        children: Vec::new(),
    };
    if mount.is_read_only_filesystem() {
        return live(NotSnapshotted::new(Reason::NoSnapshots, "read-only filesystem"));
    }
    let Some(identity) = identity else {
        return live(NotSnapshotted::error("not reachable"));
    };
    let facts = match inspector.btrfs(path, identity) {
        Ok(facts) => facts,
        Err(error) => return live(NotSnapshotted::error(error)),
    };

    let blocker = if !inspector.kernel_supported() {
        Some(NotSnapshotted::new(Reason::KernelTooOld, "the kernel lacks openat2, open_tree or mount_setattr"))
    } else if facts.quotas {
        Some(NotSnapshotted::new(Reason::Qgroups, "quota groups are enabled"))
    } else {
        None
    };
    let swaps = inspector.swap_devices();
    let unit_action = |subvol: u64, rel: PathBuf, dev: u64| match &blocker {
        Some(problem) => Action::Live(problem.clone()),
        None if swaps.contains(&dev) => {
            Action::Live(NotSnapshotted::new(Reason::Swapfile, "the subvolume holds an active swapfile"))
        }
        None => Action::Snapshot(Unit::Btrfs { fsid: facts.fsid, device: mount.source.clone(), subvol, rel }),
    };

    let action = unit_action(facts.subvol, facts.rel.clone(), identity.dev);
    let children = facts
        .children
        .iter()
        .map(|child| {
            let child_path = path.join(&child.rel);
            match &child.identity {
                Err(error) => (child_path, None, Method::Btrfs, Action::Skip(NotSnapshotted::error(error))),
                Ok(child_identity) if child.readonly => (
                    child_path,
                    Some(*child_identity),
                    Method::Btrfs,
                    Action::Live(NotSnapshotted::new(Reason::NoSnapshots, "read-only subvolume")),
                ),
                Ok(child_identity) => (
                    child_path,
                    Some(*child_identity),
                    Method::Btrfs,
                    unit_action(child.id, PathBuf::new(), child_identity.dev),
                ),
            }
        })
        .collect();
    Classified { method: Method::Btrfs, action, children }
}

pub fn build(folders: &[FolderInput], table: &MountTable, inspector: &dyn Inspector) -> Plan {
    let mut plan = Plan::default();
    let mut order: Vec<usize> = (0..folders.len()).collect();
    order.sort_by_key(|&index| match &folders[index] {
        FolderInput::Resolved { path, .. } => depth(path),
        FolderInput::Unresolved { .. } => 0,
    });
    let mut slots: Vec<Option<FolderPlan>> = vec![None; folders.len()];
    let mut roots: Vec<PathBuf> = Vec::new();
    let chosen: Vec<(&Path, Identity, u32)> = folders
        .iter()
        .filter_map(|folder| match folder {
            FolderInput::Resolved { path, identity, mount_id } => Some((path.as_path(), *identity, *mount_id)),
            FolderInput::Unresolved { .. } => None,
        })
        .collect();

    for index in order {
        slots[index] = Some(match &folders[index] {
            FolderInput::Unresolved { path, detail } => {
                FolderPlan::Unresolved { path: path.clone(), problem: NotSnapshotted::error(detail) }
            }
            FolderInput::Resolved { path, .. } if roots.iter().any(|root| path.starts_with(root)) => {
                FolderPlan::Inside { path: path.clone() }
            }
            FolderInput::Resolved { path, identity, mount_id } => match table.get(*mount_id) {
                None => {
                    FolderPlan::Unresolved { path: path.clone(), problem: NotSnapshotted::error("mount not found") }
                }
                Some(mount) => {
                    roots.push(path.clone());
                    let base = plan.entries.len();
                    plan.entries.extend(
                        folder_entries(index, path, *identity, mount, table, inspector, &chosen).into_iter().map(
                            |mut entry| {
                                entry.parent = entry.parent.map(|parent| parent + base);
                                entry
                            },
                        ),
                    );
                    FolderPlan::Root { path: path.clone(), entry: base }
                }
            },
        });
    }
    plan.folders = slots.into_iter().map(|slot| slot.expect("every folder is planned")).collect();
    plan
}

fn folder_entries(
    folder: usize,
    path: &Path,
    identity: Identity,
    mount: &Mount,
    table: &MountTable,
    inspector: &dyn Inspector,
    chosen: &[(&Path, Identity, u32)],
) -> Vec<Entry> {
    let submounts = table.visible_submounts(mount.id, path);
    let remote = |candidate: &Mount| matches!(fs_class(&candidate.fstype), FsClass::Network | FsClass::Fuse);
    let holds_choice: HashSet<u32> = submounts
        .iter()
        .filter(|submount| {
            chosen.iter().any(|(chosen_path, _, mount_id)| {
                chosen_path.starts_with(&submount.mount_point)
                    && submounts
                        .iter()
                        .any(|other| other.id == *mount_id && other.mount_point.starts_with(&submount.mount_point))
            })
        })
        .map(|submount| submount.id)
        .collect();
    let enclosing_remote = |submount: &Mount| {
        if holds_choice.contains(&submount.id) {
            return None;
        }
        submounts.iter().copied().find(|other| {
            remote(other) && other.id != submount.id && submount.mount_point.starts_with(&other.mount_point)
        })
    };
    let reachable: HashSet<u32> = submounts
        .iter()
        .filter(|submount| enclosing_remote(submount).is_none() && inspector.reachable(&submount.mount_point))
        .map(|submount| submount.id)
        .collect();
    let mut inside_remote = Vec::new();
    let mut areas = vec![(path.to_path_buf(), Some(identity), mount, true)];
    for submount in &submounts {
        if let Some(enclosing) = enclosing_remote(submount) {
            if reachable.contains(&enclosing.id) {
                let reason = if fs_class(&enclosing.fstype) == FsClass::Fuse { Reason::Fuse } else { Reason::Network };
                inside_remote.push(Entry {
                    folder,
                    path: submount.mount_point.clone(),
                    identity: None,
                    parent: None,
                    filesystem: submount.fstype.clone(),
                    noexec: submount.is_noexec(),
                    method: Method::None,
                    action: Action::Skip(NotSnapshotted::new(
                        reason,
                        format!("inside {}", enclosing.mount_point.display()),
                    )),
                });
            }
            continue;
        }
        if !reachable.contains(&submount.id) {
            continue;
        }
        let top = holds_choice.contains(&submount.id);
        let exact = chosen
            .iter()
            .find(|(chosen_path, _, mount_id)| *mount_id == submount.id && *chosen_path == submount.mount_point);
        let identity = match (exact, top, fs_class(&submount.fstype)) {
            (Some((_, chosen_identity, _)), _, _) => Some(*chosen_identity),
            (None, false, FsClass::Network | FsClass::Fuse | FsClass::Virtual) => None,
            _ => inspector.identity(&submount.mount_point).ok(),
        };
        areas.push((submount.mount_point.clone(), identity, submount, top));
    }
    let hidden_by_submount = |candidate: &Path, area: &Path| {
        submounts.iter().any(|submount| {
            submount.mount_point.starts_with(area)
                && submount.mount_point != area
                && candidate.starts_with(&submount.mount_point)
        })
    };

    let mut entries = Vec::new();
    for (area_path, area_identity, area_mount, top) in areas {
        let classified = classify(&area_path, area_identity, area_mount, top, inspector);
        let entry = |path: PathBuf, identity: Option<Identity>, method: Method, action: Action| Entry {
            folder,
            path,
            identity,
            parent: None,
            filesystem: area_mount.fstype.clone(),
            noexec: area_mount.is_noexec(),
            method,
            action,
        };
        let action = match classified.action {
            Action::Snapshot(_) | Action::Live(_) if area_identity.is_none() => {
                Action::Skip(NotSnapshotted::error("mount point is not reachable"))
            }
            action => action,
        };
        entries.push(entry(area_path.clone(), area_identity, classified.method, action));
        for (child_path, child_identity, method, action) in classified.children {
            if !hidden_by_submount(&child_path, &area_path) && inspector.reachable(&child_path) {
                entries.push(entry(child_path, child_identity, method, action));
            }
        }
    }
    entries.append(&mut inside_remote);

    if entries.len() > MAX_ENTRIES {
        entries.truncate(1);
        entries[0].action = Action::Live(NotSnapshotted::error("too many nested filesystems"));
        return entries;
    }
    entries.sort_by(|a, b| depth(&a.path).cmp(&depth(&b.path)).then_with(|| a.path.cmp(&b.path)));
    for index in 0..entries.len() {
        entries[index].parent = (0..index).rev().find(|&candidate| {
            entries[index].path.starts_with(&entries[candidate].path) && entries[index].path != entries[candidate].path
        });
    }
    entries
}

impl Plan {
    pub fn snapshot_units(&self) -> usize {
        let units: BTreeSet<UnitKey> = self
            .entries
            .iter()
            .filter_map(|entry| match &entry.action {
                Action::Snapshot(unit) => Some(unit.key()),
                _ => None,
            })
            .collect();
        units.len()
    }

    pub fn containing_entry(&self, path: &Path) -> Option<usize> {
        (0..self.entries.len())
            .filter(|&index| path.starts_with(&self.entries[index].path))
            .max_by_key(|&index| depth(&self.entries[index].path))
    }

    pub fn predict(&self) -> Vec<Outcome> {
        let mut outcomes: Vec<Outcome> = Vec::with_capacity(self.entries.len());
        for entry in &self.entries {
            let parent = entry.parent.map(|parent| outcomes[parent]);
            let has_primary = matches!(entry.action, Action::Snapshot(_));
            outcomes.push(settle(parent, || has_primary, || entry.parent.is_some() && entry.is_local()));
        }
        outcomes
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub path: PathBuf,
    pub filesystem: String,
    pub method: Method,
    pub source: Source,
    pub problem: Option<NotSnapshotted>,
    pub nested: bool,
}

impl Row {
    pub fn snapshot(&self) -> bool {
        self.source == Source::Snapshot
    }
}

pub fn rows(plan: &Plan, outcomes: &[Outcome], failures: &[Option<NotSnapshotted>]) -> Vec<Row> {
    let mut problems: Vec<Option<NotSnapshotted>> = Vec::with_capacity(plan.entries.len());
    for (index, entry) in plan.entries.iter().enumerate() {
        let own = match &entry.action {
            Action::Snapshot(_) => None,
            Action::Live(problem) | Action::Skip(problem) => Some(problem.clone()),
        };
        let failure = failures.get(index).cloned().flatten();
        let hidden_parent = entry.parent.filter(|&parent| outcomes[parent] == Outcome::Hidden);
        problems.push(match (outcomes[index], hidden_parent) {
            (Outcome::Primary, _) => None,
            (Outcome::Hidden, Some(parent)) => Some(NotSnapshotted {
                reason: problems[parent].as_ref().map_or(Reason::Error, |problem| problem.reason),
                detail: format!("inside {}", plan.entries[parent].path.display()),
            }),
            (Outcome::Hidden, None) => {
                failure.or(own).or_else(|| Some(NotSnapshotted::error("could not be mounted in the backup namespace")))
            }
            (Outcome::Live | Outcome::Fallback, _) => failure.or(own),
        });
    }

    let entry_row = |index: usize, path: PathBuf, nested: bool| {
        let entry = &plan.entries[index];
        let source = match outcomes[index] {
            Outcome::Primary => Source::Snapshot,
            Outcome::Live | Outcome::Fallback => Source::Live,
            Outcome::Hidden => Source::Skipped,
        };
        Row {
            path,
            filesystem: entry.filesystem.clone(),
            method: entry.method,
            source,
            problem: problems[index].clone(),
            nested,
        }
    };

    let mut rows: Vec<Row> = plan
        .folders
        .iter()
        .map(|folder| match folder {
            FolderPlan::Root { path, entry } => entry_row(*entry, path.clone(), false),
            FolderPlan::Inside { path } => match plan.containing_entry(path) {
                Some(index) => entry_row(index, path.clone(), false),
                None => unresolved_row(path.clone(), NotSnapshotted::error("not covered")),
            },
            FolderPlan::Unresolved { path, problem } => {
                let mut row = unresolved_row(path.clone(), problem.clone());
                if plan
                    .containing_entry(path)
                    .is_some_and(|index| matches!(outcomes[index], Outcome::Primary | Outcome::Hidden))
                {
                    row.source = Source::Skipped;
                }
                row
            }
        })
        .collect();
    let tops: HashSet<usize> = plan
        .folders
        .iter()
        .filter_map(|folder| match folder {
            FolderPlan::Root { entry, .. } => Some(*entry),
            _ => None,
        })
        .collect();
    rows.extend(
        (0..plan.entries.len())
            .filter(|index| !tops.contains(index))
            .map(|index| entry_row(index, plan.entries[index].path.clone(), true)),
    );
    rows
}

fn unresolved_row(path: PathBuf, problem: NotSnapshotted) -> Row {
    Row {
        path,
        filesystem: String::new(),
        method: Method::None,
        source: Source::Live,
        problem: Some(problem),
        nested: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[derive(Default)]
    struct FakeInspector {
        old_kernel: bool,
        swaps: HashSet<u64>,
        identities: HashMap<PathBuf, Identity>,
        btrfs: HashMap<PathBuf, BtrfsFacts>,
        blocks: HashMap<(u32, u32), BlockFacts>,
        unreachable: HashSet<PathBuf>,
    }

    impl Inspector for FakeInspector {
        fn kernel_supported(&self) -> bool {
            !self.old_kernel
        }

        fn swap_devices(&self) -> HashSet<u64> {
            self.swaps.clone()
        }

        fn identity(&self, path: &Path) -> Result<Identity, String> {
            self.identities.get(path).copied().ok_or_else(|| format!("{} unreachable", path.display()))
        }

        fn btrfs(&self, path: &Path, _identity: Identity) -> Result<BtrfsFacts, String> {
            self.btrfs.get(path).cloned().ok_or_else(|| "not btrfs".to_owned())
        }

        fn block(&self, mount: &Mount) -> Result<BlockFacts, String> {
            Ok(self.blocks.get(&(mount.major, mount.minor)).cloned().unwrap_or(BlockFacts::Plain))
        }

        fn reachable(&self, path: &Path) -> bool {
            !self.unreachable.iter().any(|hidden| path.starts_with(hidden))
        }
    }

    const FSID: [u8; 16] = [7; 16];

    fn id(dev: u64, ino: u64) -> Identity {
        Identity { dev, ino }
    }

    fn resolved(path: &str, identity: Identity, mount_id: u32) -> FolderInput {
        FolderInput::Resolved { path: PathBuf::from(path), identity, mount_id }
    }

    fn table(text: &str) -> MountTable {
        MountTable::parse(text.as_bytes()).unwrap()
    }

    fn btrfs_facts(subvol: u64, rel: &str, children: Vec<BtrfsChild>) -> BtrfsFacts {
        BtrfsFacts { fsid: FSID, subvol, rel: PathBuf::from(rel), quotas: false, children }
    }

    fn child(id: u64, rel: &str, dev: u64) -> BtrfsChild {
        BtrfsChild { id, rel: PathBuf::from(rel), readonly: false, identity: Ok(Identity { dev, ino: 256 }) }
    }

    fn summary(plan: &Plan) -> Vec<(String, Source, Option<Reason>)> {
        rows(plan, &plan.predict(), &[])
            .into_iter()
            .map(|row| (row.path.display().to_string(), row.source, row.problem.map(|problem| problem.reason)))
            .collect()
    }

    const FEDORA: &str = "\
22 1 0:30 /root / rw,relatime - btrfs /dev/vda3 rw,seclabel,compress=zstd:1,subvolid=256,subvol=/root
24 22 0:30 /home /home rw,relatime - btrfs /dev/vda3 rw,seclabel,compress=zstd:1,subvolid=257,subvol=/home
25 24 0:45 / /home/alice/nas rw,relatime - nfs4 nas:/export rw,vers=4.2
26 24 0:46 / /home/alice/drive rw,nosuid,nodev - fuse.rclone gdrive: rw,user_id=1000
27 24 259:5 / /home/alice/games rw,relatime - ext4 /dev/nvme1n1p1 rw
28 27 0:47 / /home/alice/games/cache rw - tmpfs tmpfs rw
29 24 0:48 / /home/alice/vault rw - btrfs /dev/vdb rw,subvolid=5,subvol=/
";

    fn fedora_inspector() -> FakeInspector {
        let mut inspector = FakeInspector::default();
        inspector.identities.insert("/home/alice/games".into(), id(66309, 2));
        inspector.identities.insert("/home/alice/vault".into(), id(48, 256));
        inspector.btrfs.insert(
            "/home/alice".into(),
            btrfs_facts(
                257,
                "alice",
                vec![
                    child(300, "projects/vm", 52),
                    child(301, "projects/vm/inner", 53),
                    child(302, "nas/hidden", 54),
                    BtrfsChild { id: 303, rel: "snapshots/old".into(), readonly: true, identity: Ok(id(55, 256)) },
                ],
            ),
        );
        inspector.btrfs.insert("/home/alice/vault".into(), btrfs_facts(5, "", vec![child(400, "inner", 60)]));
        inspector
    }

    #[test]
    fn plans_a_btrfs_home_with_nested_units() {
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &fedora_inspector());
        assert_eq!(
            summary(&plan),
            vec![
                ("/home/alice".to_owned(), Source::Snapshot, None),
                ("/home/alice/drive".to_owned(), Source::Skipped, Some(Reason::Fuse)),
                ("/home/alice/games".to_owned(), Source::Live, Some(Reason::NoSnapshots)),
                ("/home/alice/nas".to_owned(), Source::Skipped, Some(Reason::Network)),
                ("/home/alice/vault".to_owned(), Source::Snapshot, None),
                ("/home/alice/games/cache".to_owned(), Source::Skipped, Some(Reason::NoSnapshots)),
                ("/home/alice/projects/vm".to_owned(), Source::Snapshot, None),
                ("/home/alice/snapshots/old".to_owned(), Source::Live, Some(Reason::NoSnapshots)),
                ("/home/alice/vault/inner".to_owned(), Source::Snapshot, None),
                ("/home/alice/projects/vm/inner".to_owned(), Source::Snapshot, None),
            ]
        );
    }

    #[test]
    fn records_units_and_parents() {
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &fedora_inspector());
        let entry = |path: &str| plan.entries.iter().position(|entry| entry.path == Path::new(path)).unwrap();
        assert_eq!(
            plan.entries[0].action,
            Action::Snapshot(Unit::Btrfs { fsid: FSID, device: "/dev/vda3".into(), subvol: 257, rel: "alice".into() })
        );
        assert_eq!(plan.entries[entry("/home/alice/projects/vm/inner")].parent, Some(entry("/home/alice/projects/vm")));
        assert_eq!(plan.entries[entry("/home/alice/games/cache")].parent, Some(entry("/home/alice/games")));
        assert_eq!(plan.entries[entry("/home/alice/vault")].parent, Some(0));
        assert_eq!(plan.entries[entry("/home/alice/projects/vm")].identity, Some(id(52, 256)));
        assert_eq!(plan.entries[0].identity, Some(id(40, 900)));
    }

    #[test]
    fn drops_subvolumes_hidden_by_a_submount() {
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &fedora_inspector());
        assert!(plan.entries.iter().all(|entry| entry.path != Path::new("/home/alice/nas/hidden")));
    }

    #[test]
    fn records_which_entries_live_on_noexec_mounts() {
        let text = FEDORA.replace("/home/alice/vault rw ", "/home/alice/vault rw,nosuid,noexec ");
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(&text), &fedora_inspector());
        let noexec: Vec<_> =
            plan.entries.iter().filter(|entry| entry.noexec).map(|entry| entry.path.display().to_string()).collect();
        assert_eq!(noexec, ["/home/alice/vault", "/home/alice/vault/inner"]);
    }

    #[test]
    fn leaves_out_mounts_hidden_under_a_later_mount() {
        let text = format!(
            "{FEDORA}60 24 0:61 / /home/alice/later/inner rw - tmpfs tmpfs rw\n\
             61 24 0:62 / /home/alice/later rw - btrfs /dev/vdc rw,subvolid=5,subvol=/\n"
        );
        let mut inspector = fedora_inspector();
        inspector.identities.insert("/home/alice/later".into(), id(62, 256));
        inspector.btrfs.insert("/home/alice/later".into(), btrfs_facts(5, "", vec![]));
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(&text), &inspector);
        let paths: Vec<_> = plan.entries.iter().map(|entry| entry.path.display().to_string()).collect();
        assert!(paths.iter().all(|path| !path.starts_with("/home/alice/later/inner")), "{paths:?}");
        let later = plan.entries.iter().position(|entry| entry.path == Path::new("/home/alice/later")).unwrap();
        assert_eq!(plan.entries[later].parent, Some(0));
        assert_eq!(plan.predict()[later], Outcome::Primary);
        assert!(plan.entries.iter().all(|entry| entry.parent != Some(later)), "{paths:?}");
    }

    #[test]
    fn exposes_network_mounts_under_a_live_folder() {
        let mut inspector = fedora_inspector();
        inspector.btrfs.get_mut(Path::new("/home/alice")).unwrap().quotas = true;
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &inspector);
        let summary = summary(&plan);
        assert_eq!(summary[0], ("/home/alice".to_owned(), Source::Live, Some(Reason::Qgroups)));
        assert!(summary.contains(&("/home/alice/nas".to_owned(), Source::Live, Some(Reason::Network))));
        assert!(summary.contains(&("/home/alice/projects/vm".to_owned(), Source::Live, Some(Reason::Qgroups))));
        assert!(summary.contains(&("/home/alice/vault".to_owned(), Source::Snapshot, None)));
    }

    #[test]
    fn skips_subvolumes_with_an_active_swapfile() {
        let mut inspector = fedora_inspector();
        inspector.swaps.insert(52);
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &inspector);
        assert!(summary(&plan).contains(&("/home/alice/projects/vm".to_owned(), Source::Live, Some(Reason::Swapfile))));
    }

    #[test]
    fn refuses_snapshots_on_old_kernels() {
        let mut inspector = fedora_inspector();
        inspector.old_kernel = true;
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &inspector);
        assert_eq!(plan.snapshot_units(), 0);
        assert_eq!(summary(&plan)[0], ("/home/alice".to_owned(), Source::Live, Some(Reason::KernelTooOld)));
    }

    #[test]
    fn counts_folders_on_one_subvolume_as_one_snapshot_unit() {
        let mut inspector = FakeInspector::default();
        for name in ["Documents", "Pictures"] {
            let facts = btrfs_facts(257, &format!("alice/{name}"), vec![]);
            inspector.btrfs.insert(format!("/home/alice/{name}").into(), facts);
        }

        let plan = build(
            &[resolved("/home/alice/Documents", id(40, 901), 24), resolved("/home/alice/Pictures", id(40, 902), 24)],
            &table(FEDORA),
            &inspector,
        );

        assert_eq!(plan.entries.iter().filter(|entry| matches!(entry.action, Action::Snapshot(_))).count(), 2);
        assert_eq!(plan.snapshot_units(), 1);
    }

    const UBUNTU_ZFS: &str = "\
30 1 0:40 / / rw,relatime - zfs rpool/ROOT/ubuntu_abc rw,xattr,posixacl
31 30 0:41 / /home/alice rw,relatime - zfs rpool/USERDATA/alice_abc rw,xattr,posixacl
32 31 0:42 / /home/alice/photos rw,relatime - zfs rpool/USERDATA/alice_abc/photos rw,xattr,posixacl
33 31 0:43 / /home/alice/.zfs/snapshot/daily rw,relatime - zfs rpool/USERDATA/alice_abc@daily ro,xattr
34 30 0:44 / /media/usb rw - vfat /dev/sdb1 rw
";

    #[test]
    fn plans_zfs_datasets_and_child_datasets() {
        let mut inspector = FakeInspector::default();
        inspector.identities.insert("/home/alice/photos".into(), id(42, 34));
        inspector.identities.insert("/home/alice/.zfs/snapshot/daily".into(), id(43, 34));
        let plan = build(&[resolved("/home/alice", id(41, 34), 31)], &table(UBUNTU_ZFS), &inspector);
        assert_eq!(
            plan.entries[0].action,
            Action::Snapshot(Unit::Zfs { dataset: "rpool/USERDATA/alice_abc".into(), rel: "".into() })
        );
        assert_eq!(
            summary(&plan),
            vec![
                ("/home/alice".to_owned(), Source::Snapshot, None),
                ("/home/alice/photos".to_owned(), Source::Snapshot, None),
                ("/home/alice/.zfs/snapshot/daily".to_owned(), Source::Live, Some(Reason::NoSnapshots)),
            ]
        );
    }

    #[test]
    fn plans_a_zfs_subfolder_relative_to_its_dataset() {
        let plan =
            build(&[resolved("/home/alice/Documents", id(41, 99), 31)], &table(UBUNTU_ZFS), &FakeInspector::default());
        assert_eq!(
            plan.entries[0].action,
            Action::Snapshot(Unit::Zfs { dataset: "rpool/USERDATA/alice_abc".into(), rel: "Documents".into() })
        );
    }

    const LVM: &str = "\
40 1 253:1 / / rw - xfs /dev/mapper/rhel-root rw,attr2
41 40 253:3 / /home rw - xfs /dev/mapper/vg0-home rw,attr2
42 40 253:4 /srv/data /data rw - ext4 /dev/mapper/vg0-data rw
43 40 253:5 / /scratch rw - ext4 /dev/mapper/vg0-scratch rw
44 40 253:6 / /secret rw - ext4 /dev/mapper/secret rw
45 40 259:2 / /plain rw - ext4 /dev/nvme0n1p4 rw
";

    #[test]
    fn classifies_block_devices() {
        let mut inspector = FakeInspector::default();
        inspector.blocks.insert((253, 1), BlockFacts::Thick);
        inspector.blocks.insert((253, 3), BlockFacts::Thin { vg: "vg0".into(), lv: "home".into() });
        inspector.blocks.insert((253, 4), BlockFacts::Thin { vg: "vg0".into(), lv: "data".into() });
        inspector.blocks.insert((253, 5), BlockFacts::PoolFull { pool: "vg0/pool".into(), percent: 85.4 });
        inspector.blocks.insert((253, 6), BlockFacts::EncryptedLogicalVolume);
        let folders = [
            resolved("/home/alice", id(1, 1), 41),
            resolved("/data/x", id(2, 2), 42),
            resolved("/scratch", id(3, 3), 43),
            resolved("/secret", id(4, 4), 44),
            resolved("/plain", id(5, 5), 45),
            resolved("/etc", id(6, 6), 40),
        ];
        let plan = build(&folders, &table(LVM), &inspector);
        let rows = rows(&plan, &plan.predict(), &[]);
        let methods: Vec<_> =
            rows.iter().map(|row| (row.method, row.problem.as_ref().map(|problem| problem.reason))).collect();
        assert_eq!(
            methods,
            vec![
                (Method::LvmThin, None),
                (Method::LvmThin, None),
                (Method::LvmThin, Some(Reason::PoolFull)),
                (Method::None, Some(Reason::LuksInLv)),
                (Method::None, Some(Reason::NoSnapshots)),
                (Method::None, Some(Reason::NoSnapshots)),
            ]
        );
        assert_eq!(rows[2].problem.as_ref().unwrap().detail, "thin pool vg0/pool is 85% full");
        assert_eq!(
            plan.entries[plan.containing_entry(Path::new("/data/x")).unwrap()].action,
            Action::Snapshot(Unit::LvmThin {
                vg: "vg0".into(),
                lv: "data".into(),
                fstype: "ext4".into(),
                rel: "srv/data/x".into()
            })
        );
    }

    #[test]
    fn reads_id_mapped_mounts_live() {
        let table =
            table("70 1 0:70 / /home/alice rw,relatime,idmapped - btrfs /dev/mapper/home-alice rw,subvolid=256\n");
        let mut inspector = FakeInspector::default();
        inspector.btrfs.insert("/home/alice".into(), btrfs_facts(256, "", Vec::new()));
        let plan = build(&[resolved("/home/alice", id(70, 256), 70)], &table, &inspector);
        assert_eq!(plan.entries[0].action, Action::Live(NotSnapshotted::new(Reason::NoSnapshots, "ID-mapped mount")));
        assert_eq!(plan.entries[0].method, Method::Btrfs);
    }

    #[test]
    fn reports_network_folders_chosen_directly_as_live() {
        let table = table("50 1 0:60 / /mnt/nas rw - nfs4 nas:/ rw\n51 1 0:61 / /mnt/drive rw - fuse.sshfs host: rw\n");
        let plan = build(
            &[resolved("/mnt/nas", id(60, 1), 50), resolved("/mnt/drive", id(61, 1), 51)],
            &table,
            &FakeInspector::default(),
        );
        assert_eq!(
            summary(&plan),
            vec![
                ("/mnt/nas".to_owned(), Source::Live, Some(Reason::Network)),
                ("/mnt/drive".to_owned(), Source::Live, Some(Reason::Fuse)),
            ]
        );
    }

    #[test]
    fn folds_folders_inside_other_folders() {
        let plan = build(
            &[
                resolved("/home/alice/projects/vm/x", id(52, 77), 24),
                resolved("/home/alice", id(40, 900), 24),
                FolderInput::Unresolved { path: "/gone".into(), detail: "path is not visible to the helper".into() },
            ],
            &table(FEDORA),
            &fedora_inspector(),
        );
        assert!(matches!(plan.folders[0], FolderPlan::Inside { .. }));
        let summary = summary(&plan);
        assert_eq!(summary[0], ("/home/alice/projects/vm/x".to_owned(), Source::Snapshot, None));
        assert_eq!(summary[1], ("/home/alice".to_owned(), Source::Snapshot, None));
        assert_eq!(summary[2], ("/gone".to_owned(), Source::Live, Some(Reason::Error)));
        assert_eq!(plan.entries.iter().filter(|entry| entry.parent.is_none()).count(), 1);
    }

    #[test]
    fn never_inspects_mounts_inside_a_network_mount() {
        let text = format!("{FEDORA}60 25 259:9 / /home/alice/nas/disk rw - ext4 /dev/sdz1 rw\n");
        let mut inspector = fedora_inspector();
        inspector.identities.insert("/home/alice/nas/disk".into(), id(77, 2));
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(&text), &inspector);
        let disk = plan.entries.iter().find(|entry| entry.path == Path::new("/home/alice/nas/disk")).unwrap();
        assert_eq!(disk.identity, None);
        assert_eq!(disk.action, Action::Skip(NotSnapshotted::new(Reason::Network, "inside /home/alice/nas")));
        assert!(summary(&plan).contains(&("/home/alice/nas/disk".to_owned(), Source::Skipped, Some(Reason::Network))));
    }

    #[test]
    fn leaves_out_units_the_caller_cannot_reach() {
        let mut inspector = fedora_inspector();
        inspector.unreachable.insert("/home/alice/projects".into());
        inspector.unreachable.insert("/home/alice/nas".into());
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &inspector);
        let paths: Vec<_> = plan.entries.iter().map(|entry| entry.path.display().to_string()).collect();
        assert!(
            paths.iter().all(|path| !path.starts_with("/home/alice/projects") && !path.starts_with("/home/alice/nas")),
            "{paths:?}"
        );
        assert!(paths.contains(&"/home/alice/games".to_owned()));
    }

    #[test]
    fn collapses_oversized_folders_to_a_live_root() {
        let text = format!("{FEDORA}60 25 259:9 / /home/alice/nas/disk rw - ext4 /dev/sdz1 rw\n");
        let mut inspector = fedora_inspector();
        let children =
            (0..MAX_ENTRIES as u64).map(|index| child(1000 + index, &format!("many/{index}"), 2000 + index)).collect();
        inspector.btrfs.insert("/home/alice".into(), btrfs_facts(257, "alice", children));
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(&text), &inspector);
        assert_eq!(plan.entries.len(), 1);
        assert_eq!(plan.entries[0].path, Path::new("/home/alice"));
        assert_eq!(plan.entries[0].action, Action::Live(NotSnapshotted::error("too many nested filesystems")));
    }

    #[test]
    fn skips_unreachable_local_submounts_under_a_snapshot() {
        let mut inspector = fedora_inspector();
        inspector.identities.remove(Path::new("/home/alice/games"));
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &inspector);
        assert!(summary(&plan).contains(&("/home/alice/games".to_owned(), Source::Skipped, Some(Reason::Error))));
    }

    #[test]
    fn settles_outcomes_from_attach_results() {
        let cases = [
            (None, true, false, Outcome::Primary),
            (None, false, true, Outcome::Live),
            (Some(Outcome::Live), false, true, Outcome::Live),
            (Some(Outcome::Primary), false, true, Outcome::Fallback),
            (Some(Outcome::Fallback), false, false, Outcome::Hidden),
            (Some(Outcome::Primary), true, true, Outcome::Primary),
            (Some(Outcome::Hidden), true, true, Outcome::Hidden),
        ];
        for (parent, primary, fallback, expected) in cases {
            assert_eq!(settle(parent, || primary, || fallback), expected, "{parent:?} {primary} {fallback}");
        }
    }

    #[test]
    fn reports_failed_snapshots_as_live_with_their_reason() {
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &fedora_inspector());
        let vm = plan.entries.iter().position(|entry| entry.path == Path::new("/home/alice/projects/vm")).unwrap();
        let mut outcomes = plan.predict();
        outcomes[vm] = Outcome::Fallback;
        let mut failures = vec![None; plan.entries.len()];
        failures[vm] = Some(NotSnapshotted::new(Reason::Swapfile, "busy"));
        let row = rows(&plan, &outcomes, &failures)
            .into_iter()
            .find(|row| row.path == Path::new("/home/alice/projects/vm"))
            .unwrap();
        assert_eq!(row.source, Source::Live);
        assert_eq!(row.problem.unwrap().reason, Reason::Swapfile);
    }

    #[test]
    fn reports_entries_under_a_hidden_parent_as_skipped() {
        let plan = build(&[resolved("/home/alice", id(40, 900), 24)], &table(FEDORA), &fedora_inspector());
        let vm = plan.entries.iter().position(|entry| entry.path == Path::new("/home/alice/projects/vm")).unwrap();
        let inner =
            plan.entries.iter().position(|entry| entry.path == Path::new("/home/alice/projects/vm/inner")).unwrap();
        let mut outcomes = plan.predict();
        outcomes[vm] = Outcome::Hidden;
        outcomes[inner] = Outcome::Hidden;
        let rows = rows(&plan, &outcomes, &[]);
        let inner_row = rows.iter().find(|row| row.path == Path::new("/home/alice/projects/vm/inner")).unwrap();
        assert_eq!(inner_row.source, Source::Skipped);
        assert_eq!(inner_row.problem.as_ref().unwrap().detail, "inside /home/alice/projects/vm");
    }

    #[test]
    fn keeps_folders_chosen_inside_a_snapshot_live() {
        let plan = build(
            &[
                resolved("/home/alice", id(40, 900), 24),
                resolved("/home/alice/nas", id(45, 1), 25),
                resolved("/home/alice/drive", id(46, 1), 26),
                resolved("/home/alice/games/cache", id(47, 1), 28),
            ],
            &table(FEDORA),
            &fedora_inspector(),
        );
        assert_eq!(
            summary(&plan)[..4],
            [
                ("/home/alice".to_owned(), Source::Snapshot, None),
                ("/home/alice/nas".to_owned(), Source::Live, Some(Reason::Network)),
                ("/home/alice/drive".to_owned(), Source::Live, Some(Reason::Fuse)),
                ("/home/alice/games/cache".to_owned(), Source::Live, Some(Reason::NoSnapshots)),
            ]
        );
        let nas = plan.entries.iter().position(|entry| entry.path == Path::new("/home/alice/nas")).unwrap();
        assert_eq!(plan.entries[nas].identity, Some(id(45, 1)));
        assert_eq!(plan.entries[nas].parent, Some(0));
        assert_eq!(plan.predict()[nas], Outcome::Fallback);
    }

    #[test]
    fn keeps_the_mount_of_a_folder_chosen_below_it_live() {
        let mut inspector = fedora_inspector();
        inspector.identities.insert("/home/alice/nas".into(), id(45, 1));
        let plan = build(
            &[resolved("/home/alice", id(40, 900), 24), resolved("/home/alice/nas/photos", id(45, 9), 25)],
            &table(FEDORA),
            &inspector,
        );
        assert_eq!(summary(&plan)[1], ("/home/alice/nas/photos".to_owned(), Source::Live, Some(Reason::Network)));
        let nas = plan.entries.iter().position(|entry| entry.path == Path::new("/home/alice/nas")).unwrap();
        assert_eq!(plan.entries[nas].identity, Some(id(45, 1)));
        assert_eq!(plan.predict()[nas], Outcome::Fallback);
    }

    #[test]
    fn keeps_every_mount_above_a_folder_chosen_below_a_network_mount_live() {
        let text = format!(
            "{FEDORA}30 25 259:9 / /home/alice/nas/cache rw - ext4 /dev/sdb1 rw\n\
             31 25 259:10 / /home/alice/nas/other rw - ext4 /dev/sdc1 rw\n"
        );
        let mut inspector = fedora_inspector();
        inspector.identities.insert("/home/alice/nas".into(), id(45, 1));
        inspector.identities.insert("/home/alice/nas/cache".into(), id(70, 2));
        let plan = build(
            &[resolved("/home/alice", id(40, 900), 24), resolved("/home/alice/nas/cache/photos", id(70, 9), 30)],
            &table(&text),
            &inspector,
        );
        assert_eq!(
            summary(&plan)[1],
            ("/home/alice/nas/cache/photos".to_owned(), Source::Live, Some(Reason::NoSnapshots))
        );
        let entry = |path: &str| plan.entries.iter().position(|entry| entry.path == Path::new(path)).unwrap();
        let (nas, cache, other) =
            (entry("/home/alice/nas"), entry("/home/alice/nas/cache"), entry("/home/alice/nas/other"));
        let outcomes = plan.predict();
        assert_eq!(
            [outcomes[nas], outcomes[cache], outcomes[other]],
            [Outcome::Fallback, Outcome::Fallback, Outcome::Hidden]
        );
        assert_eq!(plan.entries[cache].parent, Some(nas));
        assert_eq!(plan.entries[cache].identity, Some(id(70, 2)));
        assert_eq!(
            plan.entries[other].action,
            Action::Skip(NotSnapshotted::new(Reason::Network, "inside /home/alice/nas"))
        );
    }

    #[test]
    fn keeps_a_virtual_mount_above_a_chosen_folder_live() {
        let table = table(
            "22 1 0:30 /root / rw - btrfs /dev/vda3 rw,subvolid=256,subvol=/root\n\
             30 22 0:25 / /run rw - tmpfs tmpfs rw\n\
             31 30 8:17 / /run/media/alice/USB rw - ext4 /dev/sdb1 rw\n\
             32 30 0:60 / /run/user/1000 rw - tmpfs tmpfs rw\n",
        );
        let mut inspector = FakeInspector::default();
        inspector.btrfs.insert("/".into(), btrfs_facts(256, "root", Vec::new()));
        inspector.identities.insert("/run".into(), id(25, 1));
        inspector.identities.insert("/run/media/alice/USB".into(), id(81, 2));
        let plan = build(
            &[resolved("/", id(30, 256), 22), resolved("/run/media/alice/USB/Photos", id(81, 9), 31)],
            &table,
            &inspector,
        );
        let outcomes = plan.predict();
        let outcome =
            |path: &str| outcomes[plan.entries.iter().position(|entry| entry.path == Path::new(path)).unwrap()];
        assert_eq!(
            [outcome("/run"), outcome("/run/media/alice/USB"), outcome("/run/user/1000")],
            [Outcome::Fallback, Outcome::Fallback, Outcome::Hidden]
        );
        assert_eq!(
            summary(&plan)[..2],
            [
                ("/".to_owned(), Source::Snapshot, None),
                ("/run/media/alice/USB/Photos".to_owned(), Source::Live, Some(Reason::NoSnapshots)),
            ]
        );
    }

    #[test]
    fn reports_unresolved_folders_under_a_snapshot_as_skipped() {
        let unresolved = |path: &str| FolderInput::Unresolved {
            path: path.into(),
            detail: "path is not visible to the helper".into(),
        };
        let plan = build(
            &[
                resolved("/home/alice", id(40, 900), 24),
                unresolved("/home/alice/drive"),
                unresolved("/home/alice/projects/vm/x"),
                unresolved("/home/alice/games/x"),
                unresolved("/gone"),
            ],
            &table(FEDORA),
            &fedora_inspector(),
        );
        assert_eq!(
            summary(&plan)[1..5],
            [
                ("/home/alice/drive".to_owned(), Source::Skipped, Some(Reason::Error)),
                ("/home/alice/projects/vm/x".to_owned(), Source::Skipped, Some(Reason::Error)),
                ("/home/alice/games/x".to_owned(), Source::Live, Some(Reason::Error)),
                ("/gone".to_owned(), Source::Live, Some(Reason::Error)),
            ]
        );
    }

    #[test]
    fn matches_unresolved_folders_by_their_raw_path() {
        use std::os::unix::ffi::OsStringExt;
        let raw = |bytes: &[u8]| PathBuf::from(std::ffi::OsString::from_vec(bytes.to_vec()));
        let table = MountTable::parse(
            b"70 1 0:70 / /home/\xffalice rw - btrfs /dev/vda3 rw,subvolid=256\n\
              71 70 0:71 / /home/\xffalice/drive rw - fuse.rclone gdrive: rw,user_id=1000\n",
        )
        .unwrap();
        let mut inspector = FakeInspector::default();
        inspector.btrfs.insert(raw(b"/home/\xffalice"), btrfs_facts(256, "", Vec::new()));
        let drive = raw(b"/home/\xffalice/drive");
        let plan = build(
            &[
                FolderInput::Resolved { path: raw(b"/home/\xffalice"), identity: id(70, 256), mount_id: 70 },
                FolderInput::Unresolved { path: drive.clone(), detail: "path is not visible to the helper".into() },
            ],
            &table,
            &inspector,
        );
        let rows = rows(&plan, &plan.predict(), &[]);
        assert_eq!(rows[0].source, Source::Snapshot);
        assert_eq!((&rows[1].path, rows[1].source), (&drive, Source::Skipped));
    }
}
