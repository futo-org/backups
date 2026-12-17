use std::cell::OnceCell;
use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::os::fd::{AsFd, BorrowedFd};
use std::os::unix::ffi::OsStringExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use crate::blockdev::{self, BlockKind};
use crate::constants::{MAX_ENTRIES, MAX_SUBVOLUME_REFS, POOL_FULL_PERCENT};
use crate::lvm::{self, LogicalVolume, ThinCheck};
use crate::model::Identity;
use crate::mountinfo::{Mount, unescape};
use crate::namespace::Credentials;
use crate::plan::{BlockFacts, BtrfsChild, BtrfsFacts, Inspector};
use crate::{btrfs, kernel, sys, users};

pub struct HostInspector {
    caller: Option<Credentials>,
    kernel: bool,
    swaps: HashSet<u64>,
    volumes: OnceCell<Result<Vec<LogicalVolume>, String>>,
}

impl HostInspector {
    pub fn new(caller: Option<Credentials>) -> Self {
        let swaps = std::fs::read_to_string("/proc/swaps")
            .map(|text| swap_files(&text))
            .unwrap_or_default()
            .iter()
            .filter_map(|path| std::fs::metadata(path).ok())
            .map(|metadata| metadata.dev())
            .collect();
        Self { caller, kernel: kernel::supported(), swaps, volumes: OnceCell::new() }
    }
}

pub fn swap_files(text: &str) -> Vec<PathBuf> {
    text.lines()
        .skip(1)
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let name = fields.next()?;
            (fields.next()? == "file").then(|| PathBuf::from(OsString::from_vec(unescape(name.as_bytes()))))
        })
        .collect()
}

const RESOLVE_LIVE: u64 = sys::RESOLVE_NO_SYMLINKS | sys::RESOLVE_NO_MAGICLINKS;

impl Inspector for HostInspector {
    fn kernel_supported(&self) -> bool {
        self.kernel
    }

    fn swap_devices(&self) -> HashSet<u64> {
        self.swaps.clone()
    }

    fn identity(&self, path: &Path) -> Result<Identity, String> {
        let fd = sys::open_dir_path(None, path, RESOLVE_LIVE).map_err(|error| error.to_string())?;
        sys::identity(fd.as_fd()).map_err(|error| error.to_string())
    }

    fn btrfs(&self, path: &Path, identity: Identity) -> Result<BtrfsFacts, String> {
        let describe = |what: &str, error: std::io::Error| format!("{what}: {error}");
        let fd = sys::open_dir_read(None, path, RESOLVE_LIVE).map_err(|error| describe("open", error))?;
        if sys::identity(fd.as_fd()).map_err(|error| describe("stat", error))? != identity {
            return Err("folder changed while it was inspected".into());
        }
        let info = btrfs::subvol_info(fd.as_fd()).map_err(|error| describe("subvolume info", error))?;
        let rel =
            btrfs::path_in_subvolume(fd.as_fd(), identity.ino).map_err(|error| describe("inode lookup", error))?;
        let quotas = btrfs::quotas_enabled(fd.as_fd()).map_err(|error| describe("quota check", error))?;
        let fsid = btrfs::fsid(fd.as_fd()).map_err(|error| describe("filesystem info", error))?;
        let mut children = Vec::new();
        let mut budget = Budget { entries: MAX_ENTRIES, refs: MAX_SUBVOLUME_REFS };
        nested_subvolumes(fd.as_fd(), info.id, &rel, Path::new(""), &mut children, &mut budget)
            .map_err(|error| describe("nested subvolumes", error))?;
        Ok(BtrfsFacts { fsid, subvol: info.id, rel, quotas, children })
    }

    fn reachable(&self, path: &Path) -> bool {
        self.caller.as_ref().is_none_or(|caller| users::reachable(caller, path))
    }

    fn block(&self, mount: &Mount) -> Result<BlockFacts, String> {
        match blockdev::classify(Path::new("/sys"), mount.major, mount.minor) {
            BlockKind::Plain => Ok(BlockFacts::Plain),
            BlockKind::EncryptedLogicalVolume => Ok(BlockFacts::EncryptedLogicalVolume),
            BlockKind::LogicalVolume => {
                let volumes = self.volumes.get_or_init(lvm::list).as_ref().map_err(Clone::clone)?;
                Ok(match lvm::check_thin(volumes, mount.major, mount.minor, POOL_FULL_PERCENT)? {
                    ThinCheck::Ready { vg, lv } => BlockFacts::Thin { vg, lv },
                    ThinCheck::Thick => BlockFacts::Thick,
                    ThinCheck::PoolFull { pool, percent } => BlockFacts::PoolFull { pool, percent },
                })
            }
        }
    }
}

struct Budget {
    entries: usize,
    refs: usize,
}

fn nested_subvolumes(
    area: BorrowedFd,
    subvol: u64,
    base: &Path,
    prefix: &Path,
    found: &mut Vec<BtrfsChild>,
    budget: &mut Budget,
) -> std::io::Result<()> {
    let mut below_base = Vec::new();
    let mut dirs = HashMap::<u64, PathBuf>::new();
    btrfs::child_subvolumes(area, subvol, |child| {
        budget.refs =
            budget.refs.checked_sub(1).ok_or_else(|| std::io::Error::other("too many subvolumes to inspect"))?;
        let dir = match dirs.entry(child.dirid) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => entry.insert(btrfs::ino_lookup(area, subvol, child.dirid)?),
        };
        let in_parent = dir.join(&child.name);
        if let Ok(below) = in_parent.strip_prefix(base) {
            budget.entries =
                budget.entries.checked_sub(1).ok_or_else(|| std::io::Error::other("too many nested subvolumes"))?;
            below_base.push((child.id, prefix.join(below)));
        }
        Ok(())
    })?;
    for (id, rel) in below_base {
        let opened = sys::open_dir_read(Some(area), &rel, sys::RESOLVE_STRICTLY_BENEATH).and_then(|fd| {
            let info = btrfs::subvol_info(fd.as_fd())?;
            if info.id != id {
                return Err(std::io::Error::other("subvolume moved while it was inspected"));
            }
            Ok((sys::identity(fd.as_fd())?, info.readonly))
        });
        let (identity, readonly) = match opened {
            Ok((identity, readonly)) => (Ok(identity), readonly),
            Err(error) => (Err(error.to_string()), false),
        };
        let reachable = identity.is_ok();
        found.push(BtrfsChild { id, rel: rel.clone(), readonly, identity });
        if reachable {
            nested_subvolumes(area, id, Path::new(""), &rel, found, budget)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_swap_files() {
        let text = "Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n\
                    /swap/swapfile                          file\t\t8388604\t\t0\t\t-2\n\
                    /dev/zram0                              partition\t8388604\t\t0\t\t100\n\
                    /home/alice/my\\040swap                 file\t\t1024\t\t0\t\t-3\n";
        assert_eq!(swap_files(text), vec![PathBuf::from("/swap/swapfile"), PathBuf::from("/home/alice/my swap")]);
    }
}
