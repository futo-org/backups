---
title: Set up a Linux server
description: Back up a server over SSH, schedule several backups and restore files from the command line
order: 7
---

You can set up FUTO Backups in an SSH session and approve the sign-in on your phone or another computer. A system service runs the backups even when nobody is signed in.

You need a [FUTO account](/getting-started/beta), root access and a 64-bit x86 or Arm server running systemd, glibc 2.34 or newer and OpenSSL 3. Debian 12, Ubuntu 22.04 and AlmaLinux 9 meet these requirements. You don't need a desktop.

**Keep a second copy of anything you cannot lose.** Save your recovery key somewhere you can reach if the server fails, and try a restore before you rely on the backup.

## Install the packages

A server needs only `futo-backups-cli` to run backups. It includes the command, the system service and the backup tools. We recommend adding `futo-backups-helper` so the engine can read files from [disk snapshots](#disk-snapshots). The helper starts on demand.

Installing the packages leaves scheduled backups off until you enable the service. The desktop app (`futo-backups`) is optional. It uses the same tools and keeps its own settings and recovery key.

### Debian and Ubuntu

If the FUTO Backups repository is already configured, install both packages with apt.

```bash
sudo apt update
sudo apt install futo-backups-cli futo-backups-helper
```

For a first install, download `futo-backups-cli_<version>_<arch>.deb` and `futo-backups-helper_<version>_<arch>.deb` from the same [Linux release](https://github.com/futo-org/backups/releases?q=linux-v&expanded=true). Choose `amd64` for x86 or `arm64` for Arm. Put just those two files in an empty directory and install them together from there.

```bash
sudo apt install ./futo-backups-cli_*.deb ./futo-backups-helper_*.deb
```

The CLI package adds the signed repository for updates when it ships with the repository key. If `/etc/apt/sources.list.d/futo-backups.sources` is missing, download both files again for each upgrade.

### Fedora, RHEL, AlmaLinux and Rocky Linux

Add the repository once, then install the two packages. Check the signing key against the fingerprint published by FUTO before accepting it. If you cannot verify the fingerprint, [ask for help](/help/support).

```bash
sudo curl -fsSL -o /etc/yum.repos.d/futo-backups.repo https://packages.futo.cloud/rpm/futo-backups.repo
sudo dnf install futo-backups-cli futo-backups-helper
```

You can also install matching RPM files from the [Linux release](https://github.com/futo-org/backups/releases?q=linux-v&expanded=true). Choose `x86_64` for x86 or `aarch64` for Arm. From a directory containing just the two packages, run `sudo dnf install ./futo-backups-cli-*.rpm ./futo-backups-helper-*.rpm`.

### openSUSE

```bash
sudo zypper addrepo https://packages.futo.cloud/rpm/futo-backups.repo
sudo zypper refresh
sudo zypper install futo-backups-cli futo-backups-helper
```

### Arch Linux

Install `futo-backups-cli-bin` and `futo-backups-helper-bin` from the AUR with your usual helper. This example uses yay.

```bash
yay -S futo-backups-cli-bin futo-backups-helper-bin
```

### Upgrading an existing installation

Upgrade the CLI and helper with your usual package manager. If you also have the desktop app, upgrade it at the same time. It requires the matching CLI version because the CLI package now supplies the backup tools. For local installs, download the packages you use from the same release and install them in one transaction.

When an upgrade replaces the CLI, the service lets active jobs finish and waits to start any new scheduled runs. A live status display may close. Once the service is idle, systemd restarts it on the new version. If a command reports that the service is restarting or incompatible, wait for the restart and try again. Use `sudo futo-backups-cli status` to check that the service is active again.

## Set up the first backup

If you're replacing a server, follow [After rebuilding a server](#after-rebuilding-a-server) first. For a new backup, run setup from a private terminal because it can display your recovery key.

```bash
sudo futo-backups-cli setup
```

1. Read the telemetry notice. Setup requires consent to share usage and diagnostic data with FUTO. This data excludes your files and recovery key.
2. Choose a device name you will recognise, such as `oak-server`. Give the service a different name from the desktop app if you use both on one machine.
3. Open the link on any device, check that the code matches the one in your terminal and approve the sign-in.
4. If you generate a [recovery key](/guides/recovery-key), save it off the server and type it back to confirm your copy. **One key unlocks all the backups managed by this CLI.** The CLI cannot change the key.
5. Choose a backup name, folder, schedule and how long to keep snapshots. The defaults back up `/` as `system` once a night, at a time between 01:00 and 04:55 in the server's time zone, and keep snapshots for 60 days.
6. Setup asks whether to enable and start the service, then whether to run the first backup now. Pressing Enter accepts each prompt. To review what root will upload first, answer `n` to both and follow the next two sections. If you accept both, setup starts the first backup for you.

If you're moving from the [standalone container](/getting-started/standalone), set up a new backup. The CLI does not import the container's settings. Keep the container's data and recovery key until you have checked your new backup and restored a file from it.

### Check what will be backed up

The service runs as root and can read other users' private files. Check the folders and exclusions. The examples below use the default backup name, `system`.

```bash
sudo futo-backups-cli folders
sudo futo-backups-cli excludes
```

A backup of `/` skips these paths by default.

- `/proc`, `/sys`, `/dev`, `/run`, `/tmp`, `/var/tmp`, `/var/cache` and `/var/lib/futo-backups-helper`
- `/swapfile`, `/swap.img` and `/snap`
- `.cache` and `.local/share/Trash` under `/root` and `/home/*`
- directories named `lost+found`, `.snapshots` or `.zfs`
- `/var/lib/docker/overlay2`, `/var/lib/docker/buildkit` and `/var/lib/containers/storage/overlay`

Docker volumes under `/var/lib/docker/volumes` are still included. For a running database, [make a database dump](/guides/databases) and back up the finished dump. Copying a database's live files can leave you with an unusable restore.

The service stores its sign-in and key in `/var/lib/futo-backups/service/private/secrets.json`. It excludes the private directory even if you disable the default exclusions. Anyone with root access can read the key. Use `sudo futo-backups-cli key verify` to check your saved copy. Only run `sudo futo-backups-cli key show` in a private terminal because it prints the key.

### Start and check the first backup

If you skipped either step during setup, run the corresponding command below. Skip both commands if you accepted both prompts.

```bash
sudo systemctl enable --now futo-backups.service
sudo futo-backups-cli run -b system
```

The first command starts the service and enables it at boot. The second starts a backup of `system` and shows progress until it finishes.

Check the result. History includes failed attempts. The snapshot list shows the copies available to restore.

```bash
sudo futo-backups-cli status
sudo futo-backups-cli history -b system --limit 5
sudo futo-backups-cli snapshots -b system
```

### Run a backup over SSH

With the service active, use `--detach` to return to the shell as soon as the service accepts the backup. You can then close the SSH session. Check progress from any session with `status --follow`.

```bash
sudo futo-backups-cli run -b system --detach
sudo futo-backups-cli status -b system --follow
```

Press Ctrl+C to stop watching. Once the service has accepted a backup or restore, it continues even if you press Ctrl+C or disconnect. To stop the job itself, request cancellation and check the history after it stops.

```bash
sudo futo-backups-cli cancel -b system
sudo futo-backups-cli history -b system --limit 1
```

With the service running, `cancel -b NAME` stops the active job for that backup. If the backup is idle, it cancels the oldest pending job that includes it. For a `run --all` batch, cancelling the current backup or one still waiting in that batch stops the current run and skips the remaining backups. Completed backups keep their results. Cancelling a queued batch leaves other jobs running.

Without the service, `run` and `restore` work in the current terminal. Keep the session open until the command finishes. Ctrl+C cancels a local job. The `--detach` and `--follow` options and the `cancel` command require the service.

### Disk snapshots

On Btrfs, ZFS and LVM thin volumes, the helper can give the backup a read-only view of your files at one point in time. Install the management tools for your filesystem. The helper removes the temporary disk snapshot after the run. Your encrypted backup stays on FUTO's storage.

If a disk snapshot is unavailable, for example on a plain ext4 or XFS partition, the engine can back up live files. You may see a warning even when the backup completed. Review the history and snapshot list before retrying.

Use `sudo futo-backups-cli settings show -b system` to see whether disk snapshots are enabled. If cleanup is still pending, the helper retries it. Check the [service logs](#check-the-service) if the warning persists.

## Add a second backup

Each backup has its own folders, exclusions, schedule, retention and history. For example, to back up finished database dumps every hour, first check that `/srv/db-dumps` exists and contains the dumps. If `system` already includes them, you can exclude the folder from that backup after checking the new one.

```bash
sudo futo-backups-cli backup add databases --folder /srv/db-dumps --schedule hourly
sudo futo-backups-cli backup list
sudo futo-backups-cli run -b databases
sudo futo-backups-cli snapshots -b databases
```

Use `-b NAME` or `--backup NAME` to select a backup when you have several. You can omit it when you have just one. Names use up to 32 lowercase letters, digits and hyphens, and cannot start with a hyphen. Use `run --all` to run every backup in name order. To start a new backup as soon as you add it, append `--run-now` to `backup add` and skip the separate `run` command.

### Reattach one existing backup

The backup must open with this machine's recovery key. Replace `ID` with its repository ID and `databases` with an unused backup name.

```bash
sudo futo-backups-cli backup add databases --existing ID --retention never --schedule manual
sudo futo-backups-cli folders -b databases
sudo futo-backups-cli excludes -b databases
```

Reattaching defaults to manual runs and keeps all existing snapshots. Check the folders and exclusions before enabling a schedule. The CLI can recover folders from the latest snapshot, but it applies the default exclusions. Restore any custom exclusions before the first run. Only [shorten retention](#change-a-schedule-or-the-files-it-covers) if you are ready to lose older snapshots.

### Change a schedule or the files it covers

```bash
sudo futo-backups-cli schedule -b system daily@02:30
sudo futo-backups-cli retention -b system 90d
sudo futo-backups-cli excludes add -b system /srv/db-dumps
sudo futo-backups-cli pause -b databases
sudo futo-backups-cli resume -b databases
```

Run `schedule` or `retention` without a new value to see the current setting. Schedules also accept `manual`, `hourly`, `weekly@sun@02:30` and quoted cron expressions such as `'cron@0 2 * * 1-5'`. Cron schedules must leave at least an hour between runs. Pausing keeps your schedule so you can resume it later.

Retention choices are `15d`, `30d`, `60d`, `90d`, `latest-two` and `never`. The last option keeps all snapshots. Shortening retention can permanently remove older snapshots.

Use `folders add` or `folders remove` with absolute paths. Use `excludes add` or `excludes remove` for patterns. Quote patterns containing wildcards so the shell leaves them intact.

Bandwidth limits, quiet hours, upload connections and read concurrency apply across backups. For example, `sudo futo-backups-cli settings throttle 1024` limits uploads to 1,024 KiB/s. Use `sudo futo-backups-cli settings throttle off` to remove the limit.

## Restore a file

Give `--target` the absolute path to an existing, empty directory. This example makes a private temporary directory and restores `/etc/hosts` from the latest backup of `/`.

```bash
sudo futo-backups-cli snapshots -b system
sudo futo-backups-cli ls -b system latest /etc
target=$(sudo mktemp -d /var/tmp/futo-restore.XXXXXXXX)
sudo futo-backups-cli restore -b system latest --target "$target" --path /etc/hosts
sudo find "$target" -type f
```

Open the restored copy and check its contents before replacing anything. For an older version, replace `latest` with the snapshot ID or a unique prefix. Repeat `--path` to select more files. Omitting `--path` restores the entire snapshot, which may need as much free space as the original backup.

### After rebuilding a server

Stop the old server's backup service so the two machines cannot run the same backup. Install the packages on the new machine and leave its service stopped. Use the original device name, sign in to the same account and enter the saved recovery key. Setup reconnects all the backups attached to that device.

**Answer `n` to both the service and first backup prompts.** Setup reads the folders from each backup's latest snapshot and applies the default exclusions and a new nightly schedule. The next run could upload files you used to exclude. Review each backup before starting the service.

```bash
sudo futo-backups-cli setup --device-name oak-server --reconnect-existing
sudo futo-backups-cli backup list
```

Check each backup by name before starting the service. Replace `system` with the name shown by `backup list`.

```bash
sudo futo-backups-cli folders -b system
sudo futo-backups-cli excludes -b system
sudo futo-backups-cli retention -b system
sudo futo-backups-cli schedule -b system
```

**Reconnected backups keep all snapshots.** During reconnect, setup accepts `--retention never` and reports any other retention preset as ignored. To set a shorter policy, change [retention](#change-a-schedule-or-the-files-it-covers) separately for each backup and confirm the change. Write-once backups keep all snapshots. The 60-day default applies to new backups.

Reapply your [exclusions and schedules](#change-a-schedule-or-the-files-it-covers). If setup cannot recover every folder, it pauses that backup. If no folder can be recovered, the folder list defaults to `/`. Correct the list and [restore any missing files](#restore-a-file) before using `resume -b system`.

If you backed up the whole server, you can restore `/var/lib/futo-backups/service/backups` to a separate directory and use the old settings for reference. Keep the new settings in place while you compare them. The private directory containing the key is excluded from backups.

When you have checked every backup, run `sudo systemctl enable --now futo-backups.service`.

## Check the service

```bash
sudo futo-backups-cli status --check
sudo futo-backups-cli doctor
sudo systemctl status futo-backups.service
sudo journalctl -u futo-backups.service -u futo-backups-helper.service --since today
```

Use `status --check` for monitoring. It returns a nonzero exit code if setup is incomplete, the service is inactive, a backup is overdue or needs attention, or the last backup failed or was incomplete. Add `-b system` to check one backup. Use `history` for details of an individual run.

`doctor` checks the helper, the service, server connectivity, clock synchronisation and private file permissions. Update the helper if it reports an old protocol. If your sign-in has expired, run `sudo futo-backups-cli login` and approve the new code.

### Share diagnostics with support

To collect a local support log for the next run of `system`, use `sudo futo-backups-cli support on -b system --runs 1`. After the run, `sudo futo-backups-cli support logs -b system` lists the files. Review them before sending them to [support](/help/support).

Add `--share-with-futo` when turning support mode on to send the log automatically if your account allows it. File paths are hidden by default. Only add `--include-paths` if you are comfortable sharing names and locations. Use `support off -b system` to stop collecting logs.

## Automate commands

Use `--json` for machine-readable output. It implies `--non-interactive`. Read standard output one JSON object per line. Sign-in and progress events can precede the final result or error. With `status --follow --json`, each update is a separate result. Keep standard error separate. A person still has to approve the sign-in code.

This example sets up a new server with a recovery key on a private, removable drive. It enables the service and runs the first backup immediately. Use `--accept-telemetry` only if you agree to share usage and diagnostic data.

```bash
sudo futo-backups-cli setup --non-interactive --accept-telemetry \
  --device-name oak-server --name system --folder / \
  --schedule daily@02:30 --retention 60d --start-service --run-now \
  --import-key-file /mnt/keys/oak-server.txt
```

In non-interactive setup, `--start-service` enables and starts the service and `--run-now` runs the first backup. Omit both to check the settings first. With `--run-now`, setup returns the result of the backup.

Running setup again keeps the existing backup settings. Use the individual commands to [change them](#change-a-schedule-or-the-files-it-covers).

Use `--import-key-file -` to read the key from standard input. To generate a key instead, replace `--import-key-file` and its argument with `--save-key-to` and a new file path on the drive. Setup refuses to overwrite a file. Remove the drive and keep it somewhere safe.

If another process holds the settings lock and the service cannot take the command, the CLI waits up to 30 seconds. Set `--wait SECONDS` to change that limit or `--wait 0` to fail immediately. The backup itself can take longer.

With `run --detach`, exit code 0 means the service accepted the job. Check `history` for its final result. If you interrupt a command connected to the service, exit code 9 can mean that you stopped watching while the job continued.

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Failed operation or failed check |
| 2 | Invalid command or root access required |
| 3 | Setup or sign-in required |
| 4 | Input or confirmation needed |
| 5 | Busy |
| 6 | Local settings or secret storage error |
| 7 | Backup, snapshot or path not found |
| 8 | Completed with warnings |
| 9 | Cancelled |

## Stop backing up

- To stop scheduled runs temporarily, use `pause` for each backup.
- To rename a backup, use `sudo futo-backups-cli backup rename databases dumps`.
- Before detaching a backup, save its repository ID from `sudo futo-backups-cli backup list --json` so you can [reattach it](#reattach-one-existing-backup). To remove just its local configuration, use `sudo futo-backups-cli backup remove databases --keep-remote`. **Without `--keep-remote`, the command requests permanent deletion of the remote backup.** You must confirm that deletion in your browser.
- To retire the whole machine, verify your saved key with `sudo futo-backups-cli key verify`, then run `sudo systemctl disable --now futo-backups.service` and `sudo futo-backups-cli unlink`. Unlinking removes local settings and the local key. Your remote backups remain available with your saved key.

Removing the packages, even with `apt purge`, leaves the server's state and recovery key on disk. Unlink the server before you give someone else access to it.
