#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Btrfs,
    Zfs,
    LvmThin,
    None,
}

impl Method {
    pub fn as_str(self) -> &'static str {
        match self {
            Method::Btrfs => "btrfs",
            Method::Zfs => "zfs",
            Method::LvmThin => "lvm-thin",
            Method::None => "none",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    NoSnapshots,
    Network,
    Fuse,
    PoolFull,
    Qgroups,
    Swapfile,
    LuksInLv,
    KernelTooOld,
    Error,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::NoSnapshots => "no-snapshots",
            Reason::Network => "network",
            Reason::Fuse => "fuse",
            Reason::PoolFull => "pool-full",
            Reason::Qgroups => "qgroups",
            Reason::Swapfile => "swapfile",
            Reason::LuksInLv => "luks-in-lv",
            Reason::KernelTooOld => "kernel-too-old",
            Reason::Error => "error",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Snapshot,
    Live,
    Skipped,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Snapshot => "snapshot",
            Source::Live => "live",
            Source::Skipped => "skipped",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotSnapshotted {
    pub reason: Reason,
    pub detail: String,
}

impl NotSnapshotted {
    pub fn new(reason: Reason, detail: impl Into<String>) -> Self {
        Self { reason, detail: detail.into() }
    }

    pub fn error(detail: impl std::fmt::Display) -> Self {
        Self::new(Reason::Error, detail.to_string())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Identity {
    pub dev: u64,
    pub ino: u64,
}
