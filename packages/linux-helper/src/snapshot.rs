use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, OwnedFd};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use crate::constants::{BTRFS_CONTAINER, BTRFS_FIRST_FREE_OBJECTID, BTRFS_FS_TREE_OBJECTID, LVM_TAG};
use crate::journal::{Item, Removal, Remover};
use crate::model::{NotSnapshotted, Reason};
use crate::mountinfo::MountTable;
use crate::plan::{Action, Entry, Plan, Unit, UnitKey};
use crate::resolve::Resolved;
use crate::{blockdev, btrfs, lvm, sys, zfs};

const RESOLVE_LIVE: u64 = sys::RESOLVE_NO_SYMLINKS | sys::RESOLVE_NO_MAGICLINKS;
const SNAPSHOT_ATTRS: u64 = sys::MOUNT_ATTR_RDONLY | sys::MOUNT_ATTR_NOSUID | sys::MOUNT_ATTR_NODEV;

pub trait JournalSink {
    fn record(&self, job: &str, item: Item) -> io::Result<()>;
}

pub struct Prepared {
    pub primary: Vec<Option<OwnedFd>>,
    pub fallback: Vec<Option<OwnedFd>>,
    pub failures: Vec<Option<NotSnapshotted>>,
}

struct StagingMount(PathBuf);

impl StagingMount {
    fn new(dir: PathBuf, mount: impl FnOnce(&Path) -> Result<(), String>) -> Result<Self, String> {
        sys::mkdir_private(&dir).map_err(|error| format!("{}: {error}", dir.display()))?;
        match mount(&dir) {
            Ok(()) => Ok(Self(dir)),
            Err(error) => {
                let _ = std::fs::remove_dir(&dir);
                Err(error)
            }
        }
    }
}

impl Drop for StagingMount {
    fn drop(&mut self) {
        let _ = sys::unmount_detach(&self.0);
        let _ = std::fs::remove_dir(&self.0);
    }
}

fn open_beneath(dir: BorrowedFd, rel: &Path, flags: libc::c_int) -> io::Result<OwnedFd> {
    let rel = if rel.as_os_str().is_empty() { Path::new(".") } else { rel };
    sys::openat2(Some(dir), &sys::cstring(rel)?, flags | libc::O_DIRECTORY, sys::RESOLVE_STRICTLY_BENEATH)
}

fn detached_tree(dir: BorrowedFd, rel: &Path, expect_ino: Option<u64>, noexec: bool) -> Result<OwnedFd, String> {
    let source = open_beneath(dir, rel, libc::O_PATH).map_err(|error| format!("{}: {error}", rel.display()))?;
    let identity = sys::identity(source.as_fd()).map_err(|error| error.to_string())?;
    if let Some(expected) = expect_ino.filter(|&ino| ino != identity.ino && !rel.as_os_str().is_empty()) {
        return Err(format!(
            "{} changed before the snapshot was taken (inode {} is now {})",
            rel.display(),
            expected,
            identity.ino
        ));
    }
    let tree = sys::open_tree_clone(source.as_fd()).map_err(|error| format!("open_tree: {error}"))?;
    let (set, clear) = if noexec { (sys::MOUNT_ATTR_NOEXEC, 0) } else { (0, sys::MOUNT_ATTR_NOEXEC) };
    sys::set_mount_attr(tree.as_fd(), SNAPSHOT_ATTRS | set, clear)
        .map_err(|error| format!("mount_setattr: {error}"))?;
    Ok(tree)
}

pub fn live_tree(entry: &Entry) -> Option<OwnedFd> {
    let identity = entry.identity?;
    let fd = sys::open_dir_path(None, &entry.path, RESOLVE_LIVE).ok()?;
    if sys::identity(fd.as_fd()).ok()? != identity {
        return None;
    }
    let tree = sys::open_tree_clone(fd.as_fd()).ok()?;
    sys::set_mount_attr(tree.as_fd(), SNAPSHOT_ATTRS, 0).ok()?;
    Some(tree)
}

pub fn mask_tree(dir: &Path) -> Result<OwnedFd, String> {
    let mount = StagingMount::new(dir.to_path_buf(), |dir| {
        sys::mount(
            "tmpfs",
            dir,
            "tmpfs",
            libc::MS_NOSUID | libc::MS_NODEV | libc::MS_NOEXEC,
            "mode=0555,size=16k,nr_inodes=8",
        )
        .map_err(|error| format!("mask: {error}"))
    })?;
    let masked = |error: io::Error| format!("mask: {error}");
    let name = |entry: &std::ffi::CStr| mount.0.join(entry.to_string_lossy().as_ref());
    std::fs::create_dir(name(crate::namespace::MASK_DIR)).map_err(masked)?;
    std::fs::File::create(name(crate::namespace::MASK_FILE)).map_err(masked)?;
    for (entry, mode) in [(crate::namespace::MASK_DIR, 0o555), (crate::namespace::MASK_FILE, 0o444)] {
        std::fs::set_permissions(name(entry), std::os::unix::fs::PermissionsExt::from_mode(mode)).map_err(masked)?;
    }
    let root = open_staging_root(&mount.0)?;
    let tree = sys::open_tree_clone(root.as_fd()).map_err(|error| format!("mask: {error}"))?;
    sys::set_mount_attr(tree.as_fd(), SNAPSHOT_ATTRS | sys::MOUNT_ATTR_NOEXEC, 0)
        .map_err(|error| format!("mask: {error}"))?;
    Ok(tree)
}

pub fn writable_tree(resolved: &Resolved) -> io::Result<OwnedFd> {
    let tree = sys::open_tree_clone(resolved.fd.as_fd())?;
    sys::set_mount_attr(tree.as_fd(), sys::MOUNT_ATTR_NOSUID | sys::MOUNT_ATTR_NODEV, sys::MOUNT_ATTR_RDONLY)?;
    Ok(tree)
}

type SubvolumeEntries = BTreeMap<u64, Vec<usize>>;

struct Creator<'a> {
    plan: &'a Plan,
    job: &'a str,
    staging: PathBuf,
    journal: &'a dyn JournalSink,
    prepared: Prepared,
}

pub fn prepare(plan: &Plan, job: &str, staging_root: &Path, budget: usize, journal: &dyn JournalSink) -> Prepared {
    let count = plan.entries.len();
    let mut creator = Creator {
        plan,
        job,
        staging: staging_root.join(job),
        journal,
        prepared: Prepared {
            primary: std::iter::repeat_with(|| None).take(count).collect(),
            fallback: std::iter::repeat_with(|| None).take(count).collect(),
            failures: vec![None; count],
        },
    };

    let mut btrfs_groups: BTreeMap<([u8; 16], &str), SubvolumeEntries> = BTreeMap::new();
    let mut zfs_groups: BTreeMap<&str, BTreeMap<&str, Vec<usize>>> = BTreeMap::new();
    let mut lvm_groups: BTreeMap<(&str, &str), (&str, Vec<usize>)> = BTreeMap::new();
    let mut admitted: BTreeSet<UnitKey> = BTreeSet::new();
    for (index, entry) in plan.entries.iter().enumerate() {
        let Action::Snapshot(unit) = &entry.action else {
            continue;
        };
        let key = unit.key();
        if admitted.len() >= budget && !admitted.contains(&key) {
            creator.prepared.failures[index] = Some(NotSnapshotted::error("snapshot limit reached"));
            continue;
        }
        admitted.insert(key);
        match unit {
            Unit::Btrfs { fsid, device, subvol, .. } => {
                btrfs_groups.entry((*fsid, device)).or_default().entry(*subvol).or_default().push(index)
            }
            Unit::Zfs { dataset, .. } => {
                zfs_groups.entry(zfs::pool_of(dataset)).or_default().entry(dataset).or_default().push(index)
            }
            Unit::LvmThin { vg, lv, fstype, .. } => {
                lvm_groups.entry((vg, lv)).or_insert_with(|| (fstype, Vec::new())).1.push(index)
            }
        }
    }

    if !admitted.is_empty()
        && let Err(error) = sys::mkdir_private(&creator.staging)
    {
        let problem = NotSnapshotted::error(format!("staging directory: {error}"));
        for (index, entry) in plan.entries.iter().enumerate() {
            if matches!(entry.action, Action::Snapshot(_)) {
                creator.prepared.failures[index].get_or_insert(problem.clone());
            }
        }
    } else {
        for (group, ((fsid, device), subvols)) in btrfs_groups.iter().enumerate() {
            creator.btrfs_group(group, *fsid, device, subvols);
        }
        for (group, (_, datasets)) in zfs_groups.iter().enumerate() {
            creator.zfs_group(group, datasets);
        }
        for (group, ((vg, lv), (fstype, entries))) in lvm_groups.iter().enumerate() {
            creator.lvm_group(group, vg, lv, fstype, entries);
        }
    }
    let _ = std::fs::remove_dir(&creator.staging);

    for (index, entry) in plan.entries.iter().enumerate() {
        if entry.parent.is_some() && entry.is_local() {
            creator.prepared.fallback[index] = live_tree(entry);
        }
    }
    creator.prepared
}

fn unit_rel(entry: &Entry) -> &Path {
    match &entry.action {
        Action::Snapshot(Unit::Btrfs { rel, .. } | Unit::Zfs { rel, .. } | Unit::LvmThin { rel, .. }) => rel,
        _ => Path::new(""),
    }
}

impl Creator<'_> {
    fn fail(&mut self, entries: &[usize], problem: NotSnapshotted) {
        for &index in entries {
            self.prepared.failures[index].get_or_insert(problem.clone());
        }
    }

    fn clone_entries(&mut self, root: BorrowedFd, entries: &[usize]) {
        for &index in entries {
            let entry = &self.plan.entries[index];
            match detached_tree(root, unit_rel(entry), entry.identity.map(|identity| identity.ino), entry.noexec) {
                Ok(tree) => self.prepared.primary[index] = Some(tree),
                Err(error) => self.prepared.failures[index] = Some(NotSnapshotted::error(error)),
            }
        }
    }

    fn btrfs_group(&mut self, group: usize, fsid: [u8; 16], device: &str, subvols: &SubvolumeEntries) {
        let all: Vec<usize> = subvols.values().flatten().copied().collect();
        let (staging, top) = match mount_top_level(&self.staging.join(format!("btrfs-{group}")), device, fsid) {
            Ok(mounted) => mounted,
            Err(error) => return self.fail(&all, NotSnapshotted::error(error)),
        };
        let job_dir = match job_directory(top.as_fd(), self.job) {
            Ok(dir) => dir,
            Err(error) => return self.fail(&all, NotSnapshotted::error(format!("snapshot directory: {error}"))),
        };
        for (subvol, entries) in subvols {
            let item = Item::Btrfs { fsid: btrfs::hex(&fsid), device: device.to_owned(), name: subvol.to_string() };
            if let Err(error) = self.journal.record(self.job, item) {
                self.fail(entries, NotSnapshotted::error(format!("journal: {error}")));
                continue;
            }
            match snapshot_subvolume(top.as_fd(), job_dir.as_fd(), *subvol) {
                Ok(snapshot) => self.clone_entries(snapshot.as_fd(), entries),
                Err(problem) => self.fail(entries, problem),
            }
        }
        drop(staging);
    }

    fn zfs_group(&mut self, group: usize, datasets: &BTreeMap<&str, Vec<usize>>) {
        let all: Vec<usize> = datasets.values().flatten().copied().collect();
        let name = zfs::snapshot_name(self.job);
        for dataset in datasets.keys() {
            if let Err(error) = self.journal.record(self.job, Item::Zfs { snapshot: format!("{dataset}@{name}") }) {
                return self.fail(&all, NotSnapshotted::error(format!("journal: {error}")));
            }
        }
        let names: Vec<String> = datasets.keys().map(|dataset| dataset.to_string()).collect();
        if let Err(error) = zfs::snapshot(&names, self.job) {
            return self.fail(&all, NotSnapshotted::error(error));
        }
        for (index, (dataset, entries)) in datasets.iter().enumerate() {
            let full = format!("{dataset}@{name}");
            let dir = self.staging.join(format!("zfs-{group}-{index}"));
            let mounted = StagingMount::new(dir, |dir| zfs::mount_snapshot(&full, dir))
                .and_then(|mount| open_staging_root(&mount.0).map(|root| (mount, root)));
            match mounted {
                Ok((_mount, root)) => self.clone_entries(root.as_fd(), entries),
                Err(error) => self.fail(entries, NotSnapshotted::error(error)),
            }
        }
    }

    fn lvm_group(&mut self, group: usize, vg: &str, lv: &str, fstype: &str, entries: &[usize]) {
        let name = lvm::snapshot_name(lv, self.job);
        if let Err(error) = self.journal.record(self.job, Item::Lvm { vg: vg.to_owned(), lv: name.clone() }) {
            return self.fail(entries, NotSnapshotted::error(format!("journal: {error}")));
        }
        let mounted = lvm::create_snapshot(vg, lv, &name)
            .and_then(|()| snapshot_device(vg, &name))
            .and_then(|device| {
                StagingMount::new(self.staging.join(format!("lvm-{group}")), |dir| {
                    let flags = libc::MS_RDONLY | libc::MS_NOSUID | libc::MS_NODEV;
                    sys::mount(&device, dir, fstype, flags, snapshot_mount_options(fstype))
                        .map_err(|error| format!("mount {device}: {error}"))
                })
            })
            .and_then(|mount| open_staging_root(&mount.0).map(|root| (mount, root)));
        match mounted {
            Ok((_mount, root)) => self.clone_entries(root.as_fd(), entries),
            Err(error) => self.fail(entries, NotSnapshotted::error(error)),
        }
    }
}

fn open_staging_root(dir: &Path) -> Result<OwnedFd, String> {
    sys::open_dir_path(None, dir, RESOLVE_LIVE).map_err(|error| format!("{}: {error}", dir.display()))
}

pub fn snapshot_mount_options(fstype: &str) -> &'static str {
    match fstype {
        "xfs" => "nouuid,norecovery",
        "ext3" | "ext4" => "noload",
        _ => "",
    }
}

fn snapshot_device(vg: &str, name: &str) -> Result<String, String> {
    let volume = lvm::get(vg, name)?.ok_or_else(|| format!("snapshot {vg}/{name} vanished"))?;
    let (Some(major), Some(minor)) = (volume.major, volume.minor) else {
        return Err(format!("snapshot {vg}/{name} is not active"));
    };
    let devname = blockdev::devname(Path::new("/sys"), major, minor)
        .ok_or_else(|| format!("no device node for {major}:{minor}"))?;
    let device = format!("/dev/{devname}");
    let rdev = std::fs::metadata(&device).map_err(|error| format!("{device}: {error}"))?.rdev();
    if rdev != libc::makedev(major, minor) {
        return Err(format!("{device} is not device {major}:{minor}"));
    }
    Ok(device)
}

fn mount_top_level(dir: &Path, device: &str, fsid: [u8; 16]) -> Result<(StagingMount, OwnedFd), String> {
    let mount = StagingMount::new(dir.to_path_buf(), |dir| {
        sys::mount(device, dir, "btrfs", libc::MS_NOSUID | libc::MS_NODEV, "subvolid=5")
            .map_err(|error| format!("mount {device}: {error}"))
    })?;
    let top = sys::open_dir_read(None, dir, RESOLVE_LIVE).map_err(|error| error.to_string())?;
    if btrfs::fsid(top.as_fd()).map_err(|error| error.to_string())? != fsid {
        return Err(format!("{device} is not the filesystem that holds the folder"));
    }
    if btrfs::subvol_info(top.as_fd()).map_err(|error| error.to_string())?.id != BTRFS_FS_TREE_OBJECTID {
        return Err("the top-level subvolume did not mount".into());
    }
    Ok((mount, top))
}

fn job_directory(top: BorrowedFd, job: &str) -> io::Result<OwnedFd> {
    let container = match open_beneath(top, Path::new(BTRFS_CONTAINER), libc::O_RDONLY) {
        Err(error) if error.raw_os_error() == Some(libc::ENOENT) => {
            btrfs::create_subvolume(top, BTRFS_CONTAINER)?;
            open_beneath(top, Path::new(BTRFS_CONTAINER), libc::O_RDONLY)?
        }
        result => result?,
    };
    let stat = sys::fstat(container.as_fd())?;
    if stat.st_uid != 0 || stat.st_ino != BTRFS_FIRST_FREE_OBJECTID {
        return Err(io::Error::other(format!("{BTRFS_CONTAINER} is not a subvolume owned by root")));
    }
    if unsafe { libc::fchmod(container.as_raw_fd(), 0o700) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let name = sys::cstring(Path::new(job))?;
    if unsafe { libc::mkdirat(container.as_raw_fd(), name.as_ptr(), 0o700) } != 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::EEXIST) {
            return Err(error);
        }
    }
    let dir = open_beneath(container.as_fd(), Path::new(job), libc::O_RDONLY)?;
    if sys::fstat(dir.as_fd())?.st_uid != 0 {
        return Err(io::Error::other("snapshot directory is not owned by root"));
    }
    Ok(dir)
}

fn snapshot_subvolume(top: BorrowedFd, job_dir: BorrowedFd, subvol: u64) -> Result<OwnedFd, NotSnapshotted> {
    let error = |what: &str, error: io::Error| NotSnapshotted::error(format!("{what}: {error}"));
    let path = btrfs::subvolume_path(top, subvol).map_err(|e| error("subvolume path", e))?;
    let source = open_beneath(top, &path, libc::O_RDONLY).map_err(|e| error("open subvolume", e))?;
    let info = btrfs::subvol_info(source.as_fd()).map_err(|e| error("subvolume info", e))?;
    if info.id != subvol {
        return Err(NotSnapshotted::error("subvolume moved while it was being snapshotted"));
    }
    let name = subvol.to_string();
    if let Err(failure) = btrfs::create_snapshot(job_dir, &name, source.as_fd()) {
        return Err(match failure.raw_os_error() {
            Some(libc::ETXTBSY) => NotSnapshotted::new(Reason::Swapfile, "the subvolume holds an active swapfile"),
            _ => error("snapshot", failure),
        });
    }
    let snapshot = open_beneath(job_dir, Path::new(&name), libc::O_RDONLY).map_err(|e| error("open snapshot", e))?;
    let created = btrfs::subvol_info(snapshot.as_fd()).map_err(|e| error("snapshot info", e))?;
    if !created.readonly || created.parent_uuid != info.uuid {
        return Err(NotSnapshotted::error("snapshot is not a read-only copy of the subvolume"));
    }
    Ok(snapshot)
}

pub struct HostRemover {
    pub staging_root: PathBuf,
}

impl Remover for HostRemover {
    fn remove(&self, job: &str, item: &Item) -> Result<Removal, String> {
        match item {
            Item::Btrfs { fsid, device, name } => self.remove_btrfs(job, fsid, device, name),
            Item::Zfs { snapshot } => match zfs::job_property(snapshot)? {
                None => Ok(Removal::Absent),
                Some(owner) if owner == job => zfs::destroy(snapshot).map(|()| Removal::Removed),
                Some(owner) => Err(format!("snapshot belongs to job {owner}")),
            },
            Item::Lvm { vg, lv } => match lvm::get(vg, lv)? {
                None => Ok(Removal::Absent),
                Some(volume) if volume.tags.iter().any(|tag| tag == LVM_TAG) => {
                    lvm::remove(vg, lv).map(|()| Removal::Removed)
                }
                Some(_) => Err(format!("{vg}/{lv} is not tagged {LVM_TAG}")),
            },
        }
    }
}

impl HostRemover {
    fn remove_btrfs(&self, job: &str, fsid: &str, device: &str, name: &str) -> Result<Removal, String> {
        let candidates = std::iter::once(device.to_owned()).chain(btrfs_devices_with_fsid(fsid));
        let dir = self.staging_root.join(format!("cleanup-{job}"));
        let mut last_error = format!("no mounted btrfs filesystem {fsid}");
        let mounted = candidates.into_iter().find_map(|device| {
            let wanted = parse_fsid(fsid)?;
            match mount_top_level(&dir, &device, wanted) {
                Ok(mounted) => Some(mounted),
                Err(error) => {
                    last_error = error;
                    None
                }
            }
        });
        let Some((_staging, top)) = mounted else {
            return Err(last_error);
        };

        let absent = |error: &io::Error| error.raw_os_error() == Some(libc::ENOENT);
        let container = match open_beneath(top.as_fd(), Path::new(BTRFS_CONTAINER), libc::O_RDONLY) {
            Err(error) if absent(&error) => return Ok(Removal::Absent),
            result => result.map_err(|error| error.to_string())?,
        };
        let job_dir = match open_beneath(container.as_fd(), Path::new(job), libc::O_RDONLY) {
            Err(error) if absent(&error) => return Ok(Removal::Absent),
            result => result.map_err(|error| error.to_string())?,
        };
        let removal = match open_beneath(job_dir.as_fd(), Path::new(name), libc::O_RDONLY) {
            Err(error) if absent(&error) => Removal::Absent,
            Err(error) => return Err(error.to_string()),
            Ok(snapshot) => {
                if !btrfs::subvol_info(snapshot.as_fd()).map_err(|error| error.to_string())?.readonly {
                    return Err("not a read-only snapshot".into());
                }
                drop(snapshot);
                btrfs::destroy_subvolume(job_dir.as_fd(), name).map_err(|error| format!("delete: {error}"))?;
                if unsafe { libc::syncfs(top.as_raw_fd()) } != 0 {
                    return Err(format!("commit the delete: {}", io::Error::last_os_error()));
                }
                Removal::Removed
            }
        };
        drop(job_dir);
        let job_name = sys::cstring(Path::new(job)).map_err(|error| error.to_string())?;
        unsafe { libc::unlinkat(container.as_raw_fd(), job_name.as_ptr(), libc::AT_REMOVEDIR) };
        Ok(removal)
    }
}

fn parse_fsid(hex: &str) -> Option<[u8; 16]> {
    let mut fsid = [0u8; 16];
    for (index, byte) in fsid.iter_mut().enumerate() {
        *byte = u8::from_str_radix(hex.get(index * 2..index * 2 + 2)?, 16).ok()?;
    }
    Some(fsid)
}

fn btrfs_devices_with_fsid(fsid: &str) -> Vec<String> {
    let Ok(table) = MountTable::read() else {
        return Vec::new();
    };
    let mut devices: Vec<String> = table
        .iter()
        .filter(|mount| mount.fstype == "btrfs" && mount.source.starts_with('/'))
        .filter(|mount| {
            sys::open_dir_read(None, &mount.mount_point, RESOLVE_LIVE)
                .ok()
                .and_then(|fd| btrfs::fsid(fd.as_fd()).ok())
                .is_some_and(|found| btrfs::hex(&found) == fsid)
        })
        .map(|mount| mount.source.clone())
        .collect();
    devices.dedup();
    devices
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Method;

    struct NoJournal;

    impl JournalSink for NoJournal {
        fn record(&self, _job: &str, _item: Item) -> io::Result<()> {
            Ok(())
        }
    }

    fn btrfs_folder(folder: usize, path: &str, subvol: u64, rel: &str) -> Entry {
        Entry {
            folder,
            path: PathBuf::from(path),
            identity: None,
            parent: None,
            filesystem: "btrfs".into(),
            noexec: false,
            method: Method::Btrfs,
            action: Action::Snapshot(Unit::Btrfs {
                fsid: [7; 16],
                device: "/dev/nonexistent".into(),
                subvol,
                rel: PathBuf::from(rel),
            }),
        }
    }

    #[test]
    fn charges_the_snapshot_limit_once_per_shared_unit() {
        let plan = Plan {
            folders: Vec::new(),
            entries: vec![
                btrfs_folder(0, "/home/alice/Documents", 257, "alice/Documents"),
                btrfs_folder(1, "/home/alice/Pictures", 257, "alice/Pictures"),
                btrfs_folder(2, "/srv", 300, ""),
            ],
        };
        let staging = std::env::temp_dir().join(format!("futo-helper-budget-{}", std::process::id()));
        std::fs::create_dir_all(&staging).unwrap();

        let prepared = prepare(&plan, "job", &staging, 1, &NoJournal);
        std::fs::remove_dir(&staging).unwrap();

        let limited: Vec<bool> = prepared
            .failures
            .iter()
            .map(|failure| failure.as_ref().is_some_and(|problem| problem.detail == "snapshot limit reached"))
            .collect();
        assert_eq!(limited, [false, false, true], "{:?}", prepared.failures);
    }

    #[test]
    fn picks_mount_options_that_skip_journal_replay() {
        assert_eq!(snapshot_mount_options("xfs"), "nouuid,norecovery");
        assert_eq!(snapshot_mount_options("ext4"), "noload");
        assert_eq!(snapshot_mount_options("f2fs"), "");
    }

    #[test]
    fn parses_hex_fsids() {
        assert_eq!(parse_fsid(&"0f".repeat(16)), Some([15; 16]));
        assert_eq!(parse_fsid("zz"), None);
        assert_eq!(parse_fsid("0f"), None);
    }
}
