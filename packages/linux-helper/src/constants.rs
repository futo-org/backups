use std::time::Duration;

pub const VERSION: &str = match option_env!("FUTO_BACKUPS_HELPER_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

pub const BUS_NAME: &str = "org.futo.Backups.Helper1";
pub const OBJECT_PATH: &str = "/org/futo/Backups/Helper1";
pub const JOB_PATH_PREFIX: &str = "/org/futo/Backups/Helper1/Job";

pub const ACTION_SNAPSHOT: &str = "org.futo.backups.snapshot-own-folders";
pub const ACTION_CONFIRM_OWNER: &str = "org.futo.backups.confirm-owner";
pub const ACTION_CLEAN_UP: &str = "org.futo.backups.clean-up";

pub const DEFAULT_RESTIC: &str = "/usr/lib/futo-backups/restic";
pub const CONFIG_PATH: &str = "/etc/futo-backups/helper.conf";
pub const RESTIC_ENV_OVERRIDE: &str = "FUTO_BACKUPS_HELPER_RESTIC";
pub const STATE_DIR: &str = "/var/lib/futo-backups-helper";
pub const RUNTIME_DIR: &str = "/run/futo-backups-helper";
pub const JOURNAL_FILE: &str = "journal.json";
pub const LOCK_FILE: &str = "lock";

pub const BTRFS_CONTAINER: &str = "@futo-backups-snapshots";
pub const ZFS_SNAPSHOT_PREFIX: &str = "futo-backups-";
pub const ZFS_JOB_PROPERTY: &str = "org.futo.backups:job";
pub const LVM_TAG: &str = "futo-backups";
pub const LVM_SUFFIX: &str = "_futo_";
pub const LVM_NAME_MAX: usize = 127;

pub const RESTIC_FEATURES_ENV: &str = "RESTIC_FEATURES";
pub const RESTIC_DEVICE_ID_FEATURE: &str = "device-id-for-hardlinks";
pub const RESTIC_COMMAND: &str = "backup";

pub const POOL_FULL_PERCENT: f64 = 70.0;
pub const IDLE_EXIT: Duration = Duration::from_secs(60);
pub const IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(5);
pub const CANCEL_GRACE: Duration = Duration::from_secs(30);
pub const SIGNAL_SPACING: Duration = Duration::from_millis(250);
pub const LOCK_WAIT: Duration = Duration::from_secs(20);
pub const LEFTOVER_RETRY_DELAY: Duration = Duration::from_secs(30);
pub const LEFTOVER_RETRY_MAX_DELAY: Duration = Duration::from_secs(600);
pub const CLEANUP_ATTEMPTS: u32 = 6;
pub const CLEANUP_RETRY_DELAY: Duration = Duration::from_millis(250);
pub const ORPHAN_ROUNDS: u32 = 20;
pub const ORPHAN_ROUND_DELAY: Duration = Duration::from_millis(50);

pub const PROTOCOL: u32 = 3;
pub const MAX_BACKUP_PATHS: usize = MAX_SNAPSHOTS_PER_JOB;
pub const MAX_ARGS: usize = 4096;
pub const MAX_ARGS_BYTES: usize = 1 << 20;
pub const MAX_ENV: usize = 256;
pub const MAX_ENTRIES: usize = 2048;
pub const MAX_SUBVOLUME_REFS: usize = 4 * MAX_ENTRIES;
pub const MAX_SNAPSHOTS_PER_JOB: usize = 64;
pub const MAX_SNAPSHOTS_TOTAL: usize = 256;
pub const MAX_CONFIRM_REASON: usize = 256;

pub const TOOL_PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

pub const BTRFS_FIRST_FREE_OBJECTID: u64 = 256;
pub const BTRFS_FS_TREE_OBJECTID: u64 = 5;
