# FUTO Backups snapshot helper (Linux)

`futo-backups-helper` is the root service that runs restic backups from point-in-time disk snapshots for desktop
users and root services. It snapshots the Btrfs subvolumes, ZFS datasets and LVM thin volumes the chosen folders
touch. In a private mount namespace it bind-mounts each snapshot read-only over its live path, drops privileges
and runs its own restic with the caller's uid and `no_new_privs`. Restic records the real paths. The helper attempts
to delete the snapshots when restic exits, the job is cancelled, or the caller drops off the bus.

It is D-Bus activated on the system bus and exits after a minute idle. For uid 0, `StartBackup`, `ConfirmOwner`,
`RecentLog` and `CleanUp` skip polkit, so a headless server can use the helper without running polkitd.

## Develop

```sh
mise run helper:build        # release binary in target/release
mise run helper:check        # cargo fmt --check, clippy -D warnings, tests
mise run helper:integration  # privileged tests with sudo: loop devices, Btrfs, LVM, ZFS, the system bus
```

`helper:integration` needs `btrfs-progs`, `lvm2`, `thin-provisioning-tools`, `xfsprogs`, Python 3 and FUTO's restic
(`mise run restic:install` at the repository root). It creates loop devices, mounts, a test user and polkit rules, and
removes them again. Extra suites switch on with `FUTO_HELPER_ZFS_TESTS=1` (needs `zfsutils-linux`; never run it in a
container, the pool lands on the host kernel), `FUTO_HELPER_SWAP_TESTS=1` (adds a swapfile to the host),
`FUTO_HELPER_DBUS_TESTS=1` (installs the helper and data files system-wide) and `FUTO_HELPER_DBUS_SNAPSHOT_TESTS=1`.
CI runs all of them on `ubuntu-latest`. To run the ZFS cases on their own, run
`FUTO_HELPER_ZFS_TESTS=1 cargo test --test privileged` as root with OpenZFS installed.

`examples/client.rs` is a command-line client of the D-Bus API, used by the system bus tests:
`cargo run --example client -- probe ~/Documents`.

## Install layout

The helper depends on `futo-backups-cli` at the same version or newer. The CLI supplies the restic executable and
its symlink. Installing the helper on a server does not require the desktop package.

| File | Installed as |
|---|---|
| `target/release/futo-backups-helper` (deb and rpm) | `/usr/libexec/futo-backups/futo-backups-helper` |
| `target/release/futo-backups-helper` (pacman) | `/usr/lib/futo-backups/futo-backups-helper` |
| `futo-backups-helper.THIRD-PARTY-NOTICES.txt` | `/usr/lib/futo-backups/`, next to the app, whose About dialog reads it |
| FUTO's restic | `/usr/lib/futo-backups/restic` |
| `data/futo-backups-helper.service`, `data/futo-backups-helper-cleanup.service` | `/usr/lib/systemd/system/` (enable the cleanup unit) |
| `data/org.futo.Backups.Helper1.service` | `/usr/share/dbus-1/system-services/` |
| `data/org.futo.Backups.Helper1.conf` | `/usr/share/dbus-1/system.d/` |
| `data/org.futo.backups.policy` | `/usr/share/polkit-1/actions/` |

The deb and rpm use `/usr/libexec` because SELinux leaves a `lib_t` helper started by systemd in `init_t`, where it cannot start backups.

The restic path can be changed only in the root-owned `/etc/futo-backups/helper.conf` (`restic=/path`, ignored unless
owned by root and not group- or world-writable) or with `FUTO_BACKUPS_HELPER_RESTIC` in the helper's own environment.
The journal lives in `/var/lib/futo-backups-helper`, staging mounts in `/run/futo-backups-helper`.

## D-Bus API

Bus name `org.futo.Backups.Helper1`, object `/org/futo/Backups/Helper1`, interface `org.futo.Backups.Helper1`.

### `Version` property (`s`)

The helper's release version. `packaging/package.sh` builds it with the
release version in `FUTO_BACKUPS_HELPER_VERSION`; other builds report the version in `Cargo.toml`.

### `Protocol` property (`u`)

The helper's wire protocol, currently 3. Protocol 3 adds the `Cleanup` signal and `Leftovers` method. The
folder channel and `Finished` signature use the protocol 2 format.

### Folder channel (`h`)

Pass one end of a close-on-exec `AF_UNIX` stream socket pair over D-Bus. On the other end, send a four-byte header
(two little-endian unsigned 16-bit counts for folders and writable paths) with the directory fds in a single
`SCM_RIGHTS` message, folders first, then writable paths. Close the sending end after writing the frame. The helper
requires an exact match between the header and the received directory fds, followed by EOF within two seconds.
Open each directory fd with `O_PATH`. At most 64 directory fds can be sent per call, matching the per-job snapshot budget.

Passing directory fds directly through the system bus can disconnect the client under SELinux, which allows the bus to pass the socket.

### `RecentLog() → as`

Returns recent helper events for the calling uid and path-free service events (startup, version, protocol and idle
exit). The helper keeps up to 500 lines per uid and 32 service lines in memory until it exits. The uid comes from the bus, and
events from other users and global snapshot sweeps are excluded. Root receives its own events without polkit.
For non-root callers, the polkit action `org.futo.backups.recent-log` allows
active sessions and requires administrator authentication for inactive sessions and other callers. A denied request
returns `AccessDenied`. Set `ALLOW_INTERACTIVE_AUTHORIZATION` to allow polkit to ask.

### `Probe(h folders_channel) → aa{sv}`

One dict per folder fd, in order. Read-only and allowed for any caller. The writable count must be zero.
A header with both counts zero checks the helper without probing any folders.
Returns `org.futo.Backups.Helper1.Error.Busy` while another folder request for the same uid is reading its channel or preparing descriptors. Clients can retry with a fresh channel.

| Key | Type | Value |
|---|---|---|
| `path` | `s` | the folder's path |
| `filesystem` | `s` | the mount's type: `btrfs`, `zfs`, `ext4`, `xfs`, `nfs4`, `fuse.rclone`, … |
| `method` | `s` | `btrfs`, `zfs`, `lvm-thin` or `none` |
| `snapshot` | `b` | whether a backup would read the folder from a snapshot |
| `reason` | `s` | empty when `snapshot` is true, otherwise one of the reasons below |
| `detail` | `s` | short English detail for logs |
| `nested` | `aa{sv}` | units below the folder that the caller can reach (submounts, nested subvolumes, child datasets), each with `path`, `filesystem`, `method`, `snapshot`, `reason`, `detail` and `source` (what a backup would do with it: `snapshot`, `live` or `skipped`) |

Reasons: `no-snapshots`, `network`, `fuse`, `pool-full`, `qgroups`, `swapfile`, `luks-in-lv`, `kernel-too-old`,
`error`.

### `ProbeDiagnostics(h folders_channel) → aa{sv}`

Uses the same request and response format as `Probe`. Diagnostic probes have their own per-uid slot, so a stalled
diagnostic probe does not block the backup's `Probe` or `StartBackup` requests.

### `StartBackup(h folders_channel, h stdout, h stderr, as args, a{ss} env) → o job`

- `folders_channel`: Send at least one folder and up to 64 folders and writable paths together. Use `O_PATH`
  directory fds the app opened as the user, so permissions and symlinks are the user's.
- Writable paths are directories restic must be able to write: the restic cache dir, `TMPDIR` and the repository
  directory if the repository is local. They are re-bound live and writable after the snapshot binds.
  A writable path may not contain a folder, have mounts below it, or be read-only where the caller sees it; use
  dedicated directories, for example under `~/.cache`.
- `stdout`, `stderr`: where restic writes. stdin is `/dev/null`, so restic's `--stop-on-stdin-close` cannot be used.
- `args`: restic's arguments; `args[0]` must be `backup`. Paths in `args` are the live paths.
- `env`: restic's whole environment (nothing else is inherited). The helper always adds
  `device-id-for-hardlinks` to `RESTIC_FEATURES`, so directory metadata is not uploaded again on every run (restic
  #3041). Use the same setting for live backups so metadata does not flip between the two modes.

The caller's uid comes from the bus (`GetConnectionCredentials`). Only one job can run per uid, including uid 0.
The caller's mount namespace must belong to the host's user namespace (checked through the process the bus reports),
so Flatpak apps and other unprivileged sandboxes cannot reach files through restic that their sandbox hides.
The same namespace and writable path checks apply to root.

For non-root callers the polkit action is `org.futo.backups.snapshot-own-folders` with subject `system-bus-name`.
Set the `ALLOW_INTERACTIVE_AUTHORIZATION` message flag to let polkit prompt (it only does for `allow_any`, such as
SSH sessions). Restic runs with the groups the bus reports for the connection, using the account's primary group
if the connection has it. It reads only what the caller could read live.

For root backups, restic runs with uid and gid 0, supplementary group 0 and only `CAP_DAC_READ_SEARCH` in its
effective, permitted, inheritable, bounding and ambient sets. It can read other users' private files through the
read-only snapshots. It cannot remount or unmount them, and normal file permissions still govern writes to live
paths such as the root-owned cache under `/var/cache/futo-backups`. Without `CAP_SYS_ADMIN`, restic cannot read
`trusted.*` extended attributes.

A folder whose snapshot cannot be taken or mounted is read live in the same run and reported with its reason.
StartBackup reports these errors when the backup cannot run through the helper.

| Error | When |
|---|---|
| `org.futo.Backups.Helper1.Error.AccessDenied` | polkit denied the request |
| `org.futo.Backups.Helper1.Error.InvalidArgs` | bad arguments, environment or fds |
| `org.futo.Backups.Helper1.Error.Busy` | a backup already runs for this user, or another folder request is reading its channel or preparing descriptors |
| `org.futo.Backups.Helper1.Error.Unsupported` | kernel without `openat2`, `open_tree` or `mount_setattr`, restic missing, the snapshot journal is unreadable, a bus that does not report the caller's process or a non-root caller's groups, or a caller in a sandbox with its own user namespace |
| `org.futo.Backups.Helper1.Error.Failed` | the namespace could not be built |
| `org.futo.Backups.Helper1.Error.NoAgent` | polkit wanted to ask the user, but no authentication agent runs in the caller's session |

When StartBackup returns an error, no restic process remains for that request and any slot it reserved is released.
The helper attempts snapshot cleanup before replying. If removal or a journal update fails, the affected entries
remain in the journal for a later cleanup.
When it returns a job path, the job always ends with `Finished`. Subscribe to `Finished` on
`org.futo.Backups.Helper1.Job` from the helper before calling StartBackup: a short backup can finish before the reply
arrives.

### Job object `/org/futo/Backups/Helper1/Job/<n>`, interface `org.futo.Backups.Helper1.Job`

- `Cancel()`: interrupts restic with SIGINT, which a restic started with `--graceful-stop` takes as a request to stop
  safely. Another `Cancel()` sends SIGINT again, which makes it stop at once. SIGKILL follows 30 seconds after the
  first. Allowed for the job's user.
- signal `Finished(i exit_code, aa{sv} folders)`: `exit_code` is restic's exit code, or minus the
  signal number if it died on one. `folders` has one dict per folder fd, in order, followed by one per nested unit:

| Key | Type | Value |
|---|---|---|
| `path` | `s` | live path |
| `source` | `s` | `snapshot`, `live` or `skipped` (a network, FUSE or memory mount under a snapshot; restic sees an empty directory there) |
| `reason` | `s` | empty for `snapshot`, otherwise as for Probe |
| `filesystem` | `s` | the mount's type |
| `detail` | `s` | short English detail |
| `nested` | `b` | false for the folders, true for nested units |

The helper emits `Cleanup(a{sv} cleanup)` immediately before `Finished` on the same job path. The dictionary contains
`status` (`s`, either `removed` or `pending-retry`) and `units` (`aa{sv}`). Each pending unit has a storage `path` and a
short `reason` (both `s`). For example, a ZFS pool may still be waiting to be imported. The cleanup status is independent
of restic's exit code.

The helper sends both signals only to the caller's connection and removes the job object after `Finished`. If the
caller's connection closes, the helper cancels the job.

### `ConfirmOwner(s reason) → b`

Returns true for root. For other callers, the polkit action is `org.futo.backups.confirm-owner` (`auth_self`,
always interactive). A nonempty `reason` replaces polkit's message. Returns false when the user cancels or fails,
and answers `NoAgent` when no polkit authentication agent runs in the caller's session.

### `Leftovers() → as`

Returns the storage paths of pending units from the caller's own finished jobs. Active jobs and journal entries
written before the helper began recording the owning uid are excluded.

### `CleanUp() → u`

Removes snapshots left behind by earlier jobs and returns how many it removed. If another pass already owns a
pending job, this call reports `Busy` after processing the other jobs. For non-root callers the polkit action is
`org.futo.backups.clean-up` (`auth_admin_keep`, `NoAgent` without an authentication agent).

## How a backup runs

The helper uses `CAP_SYS_PTRACE` to inspect the mount namespace and root directory of a root caller whose
capabilities exceed the helper's. It uses `CAP_SETPCAP` to restrict the child's bounding set and lock securebits
before exec. Restic runs without either capability.

1. Each folder fd is re-resolved in the helper's namespace (`openat2` without symlinks) and must match the fd's device
   and inode. Its mount, from `statx` and `/proc/self/mountinfo`, decides the unit: the Btrfs subvolume holding it
   (`GET_SUBVOL_INFO`, `INO_LOOKUP`), the ZFS dataset, or the LVM thin volume (`/sys/dev/block/M:m/dm/uuid` and
   `lvs`). Submounts below it and nested Btrfs subvolumes the caller can reach are planned one by one: snapshot and
   bind them, re-bind them live (local filesystems without snapshots, and any mount that holds one of the folders),
   or skip them (network, FUSE, tmpfs). A skipped mount point is covered with an empty read-only directory, so restic
   never reads what the mount hid, and every skip is reported. ID-mapped mounts are read live.
2. Every snapshot is written to the journal and fsynced before it is created. Btrfs: read-only `SNAP_CREATE_V2` under
   a private mount of the top-level subvolume, in `@futo-backups-snapshots/<job>/<subvolume id>`, skipped while quota
   groups are on or a swapfile is active. ZFS: one `zfs snapshot -o org.futo.backups:job=<job>` per pool for all its
   datasets, mounted with `mount -t zfs`. LVM thin: `lvcreate -s -n <lv>_futo_<job> --addtag futo-backups -K`, mounted
   read-only (`nouuid,norecovery` for XFS, `noload` for ext4), skipped when the pool's data or metadata is 70% full.
   Each snapshot directory is cloned with `open_tree(OPEN_TREE_CLONE)` and made read-only.
3. A child unshares its mount namespace, makes it private, detaches the helper's staging mounts, attaches the clones
   over the live paths shallowest first
   (verifying each target's device and inode, or resolving it beneath its parent's clone), re-binds the writable
   paths the same way (one inside another writable path is resolved beneath that bind and its device and inode
   verified), sets the caller's groups, gid and uid, `PR_SET_NO_NEW_PRIVS` and `PR_SET_PDEATHSIG`, marks every other
   fd close-on-exec and execs restic.
4. Each backup runs in its own session and process group. When restic exits, the helper stops remaining group
   members and checks the job's private root mount to find adopted processes that changed sessions. It keeps the
   leader's PID reserved until the group is clear. If processes remain after the initial retries, the helper reports
   pending cleanup, keeps the snapshots journaled and checks again before removing them on a later pass.

The helper retries journaled leftovers at startup, during service with a backoff from 30 seconds to 10 minutes,
and before releasing the bus name on idle exit. The boot-time `futo-backups-helper --cleanup` also retries them.
Removal requires the helper's naming convention and filesystem-specific ownership checks. ZFS entries for
unimported pools stay pending. The helper records the pool GUID before creating the snapshots, then saves each
snapshot's GUID and creation transaction group before mounting it. A received copy can share a snapshot's GUID
but has a different creation transaction. Cleanup checks both values and the local job property before removing a
snapshot. If the dataset or pool moved, it saves the new snapshot name first. An unverified identity or a changed
job property leaves the snapshot pending. Older entries without pool GUIDs use their original names.

A `journal.json` the helper cannot parse, or one from another version, is left in place and nothing is removed:
Probe and StartBackup answer `Unsupported` and CleanUp answers
`Failed` until an administrator removes the snapshots it lists and then repairs or deletes the file. The helper reads
it again at its next activation (it exits after a minute idle).

Under systemd a crash takes restic and everything it started down with the service's cgroup. When dbus-daemon starts
the helper directly (`Exec=`, no systemd), only restic itself gets `PR_SET_PDEATHSIG`; processes restic started can
outlive a crash and keep its snapshots busy until they exit, after which the next start removes them.
