---
title: Set up on Linux
description: Install the FUTO Backups Linux app and back up the folders on your computer
order: 6
---

The Linux app backs up folders on your computer on a schedule. It runs in the background, with a tray icon on desktops that have a tray, and it can read your folders from a disk snapshot.

> [!WARNING]
> Keep a second copy of each file that you cannot lose. The Linux app is in alpha, which is earlier than the rest of the beta.

Before you start, [join the beta](/getting-started/beta) and make sure that you can sign in at [backups.futo.cloud](https://backups.futo.cloud).

## What you need

- A 64-bit computer with an x86 (amd64) or Arm (arm64) processor.
- A distribution with GTK 4.14 and libadwaita 1.5 or newer, such as Ubuntu 24.04, Debian 13, Fedora 42 or a later version of one of them. Distributions based on Ubuntu 24.04, such as Linux Mint 22 and Pop!_OS 24.04, work too, and so does Arch Linux.
- A distribution that uses systemd.

## Install the app

FUTO publishes two packages:

- `futo-backups`: the app.
- `futo-backups-helper`: the helper for [disk snapshots](#disk-snapshots) and the [recovery key](#your-recovery-key) owner check. Install it too, unless you have a reason not to.

Both come from the FUTO Backups package repository at `packages.futo.cloud`, which is signed with the FUTO Backups packages key. The key's fingerprint is `REPLACE-WITH-THE-PACKAGES-KEY-FINGERPRINT`. If your package manager shows a different fingerprint when it asks you to trust the key, stop and [ask for help](/help/support).

Updates come through your system's software updates, like the rest of your apps. The app does not update itself.

### Debian and Ubuntu

The quickest way is to install a package file, which also adds the repository:

1. Open the newest [FUTO Backups for Linux release](https://github.com/futo-org/backups/releases?q=linux-v&expanded=true).
2. Download `futo-backups_<version>_amd64.deb`. For a computer with an Arm processor, download `futo-backups_<version>_arm64.deb`.
3. In a terminal, go to the folder that you downloaded it to, install it, then install the helper from the repository that it added:

```bash
cd ~/Downloads
sudo apt install ./futo-backups_*.deb
sudo apt update
sudo apt install futo-backups-helper
```

To add the repository yourself instead, first download the key and check its fingerprint:

```bash
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://packages.futo.cloud/futo-backups.asc | sudo tee /etc/apt/keyrings/futo-backups.asc > /dev/null
gpg --show-keys /etc/apt/keyrings/futo-backups.asc
```

If the fingerprint is the same as the one above, add the repository and install both packages:

```bash
sudo tee /etc/apt/sources.list.d/futo-backups.sources > /dev/null <<'EOF'
Types: deb
URIs: https://packages.futo.cloud/apt
Suites: stable
Components: main
Signed-By: /etc/apt/keyrings/futo-backups.asc
EOF
sudo apt update
sudo apt install futo-backups futo-backups-helper
```

### Fedora and openSUSE

To install a package file, download `futo-backups-<version>.x86_64.rpm` from the newest [FUTO Backups for Linux release](https://github.com/futo-org/backups/releases?q=linux-v&expanded=true), or `futo-backups-<version>.aarch64.rpm` for an Arm processor. It also adds the repository. Install it and the helper from the folder that you downloaded it to. On Fedora, run:

```bash
cd ~/Downloads
sudo dnf install ./futo-backups-*.rpm
sudo dnf install futo-backups-helper
```

On openSUSE, run:

```bash
cd ~/Downloads
sudo zypper install ./futo-backups-*.rpm
sudo zypper refresh
sudo zypper install futo-backups-helper
```

To add the repository yourself on Fedora, run:

```bash
sudo dnf config-manager addrepo --from-repofile=https://packages.futo.cloud/rpm/futo-backups.repo
sudo dnf install futo-backups futo-backups-helper
```

On openSUSE, run:

```bash
sudo zypper addrepo https://packages.futo.cloud/rpm/futo-backups.repo
sudo zypper refresh
sudo zypper install futo-backups futo-backups-helper
```

The first install asks you to trust the FUTO Backups packages key. Compare its fingerprint with the one above before you accept.

### Fedora Atomic

On Fedora Silverblue, Kinoite, Bazzite and the other Atomic desktops, add the repository and layer both packages:

```bash
sudo curl -fsSL -o /etc/yum.repos.d/futo-backups.repo https://packages.futo.cloud/rpm/futo-backups.repo
rpm-ostree install futo-backups futo-backups-helper
systemctl reboot
```

### Arch Linux

On Arch Linux and distributions based on it, such as CachyOS and Manjaro, install `futo-backups-bin` from the AUR with your AUR helper. For disk snapshots and the recovery key owner check, also install `futo-backups-helper-bin`:

```bash
yay -S futo-backups-bin futo-backups-helper-bin
```

## Set up the app

Open **FUTO Backups** from your app menu. It shows the setup steps in this order:

1. Telemetry. To continue during the beta, select **Continue** to share diagnostic data with FUTO. This data does not include your files or your recovery key.
2. Sign in. Select **Sign In**. Your browser opens the FUTO sign-in page with a code. Make sure that this code is the same as the code in the app, then approve. The app then continues.
3. Save your recovery key. Select **Save to File**, **Copy** or **Print**. Then select "I saved my recovery key somewhere safe" and type the key again. This makes sure that your copy is correct. Read [your recovery key](/guides/recovery-key) before you continue.
4. Choose what to back up. Select a preset or select **Choose Other Folders**. The app shows the total size of the folders that you select.
5. Ready to back up. A snapshot is the copy of your folders that one backup makes. Make sure that the schedule and the time to keep snapshots are correct, keep **Open FUTO Backups at login** on, then select **Back Up Now**.

There are three presets:

- **Essentials**: Documents and Desktop.
- **Essentials + Media**: Documents, Desktop, Pictures, Videos and Music.
- **Everything**: your whole home folder.

If you already back up another Linux computer, select **I Already Have a Recovery Key** at step 3. The app shows the Linux computer backups on your account. Select the backup that this computer continues, or start a new one. Then type the recovery key of that backup. You cannot currently select a Mac, Windows or [standalone container](/getting-started/standalone) backup in the Linux setup.

By default, the app does not back up caches, the Trash, or the container and Flatpak app storage in your home folder. To change what the app backs up or excludes, go to **Folders**.

## Use the app

When you close the window, FUTO Backups keeps running in the background. To quit, select **Quit** in the main menu or press Ctrl+Q. Quitting stops scheduled backups until you open FUTO Backups again.

On desktops with a tray, such as KDE Plasma, Cinnamon, Xfce, COSMIC and Ubuntu's desktop, the FUTO Backups icon in the tray shows the status of a backup, when the last and next backups are, and has **Back Up Now**. Select the icon to open the window. GNOME as most distributions ship it, for example on Fedora Workstation, has no tray. There, open **FUTO Backups** from the app menu to see the progress of a backup. This opens the app that is already running. On a desktop without a tray, closing the window before setup is finished quits the app.

Keep **Open at login** on, under **Settings** → **General**. If this setting is off, scheduled backups stop when you restart your computer. If the setting is on and the app still does not start after you sign in, see [backups do not run after a restart](/help/troubleshooting#backups-do-not-run-after-a-restart).

You can change these settings:

- Schedule: on **Overview**, select **Manual**, **Hourly**, **Daily**, **Weekly** or **Custom**. The default is one time each day, around midday. If your computer was asleep at that time, the backup starts when your computer wakes.
- Keep awake: under **Settings** → **Scheduled backups**, **Keep this computer awake** stops your computer from going to sleep on its own during a backup. This setting is on by default. Closing the lid still puts your computer to sleep.
- Backup conditions: under **Settings** → **Scheduled backups**, a scheduled backup can wait until your computer is on power, on Ethernet, connected to an external display or attached to a USB device such as your dock. If the conditions stay unmet, the backup runs anyway after 3 days. You can change this time or select **Never**. **Back Up Now** does not wait for the conditions.
- Snapshots to keep: under **Settings** → **Snapshots**, select 15, 30, 60 or 90 days, the latest two backups, all backups, or your own rules. The default is 60 days.
- Upload limit: under **Settings** → **Bandwidth**, set the maximum upload speed. To remove the limit at night, turn on **Full speed at night**.
- Failure notifications: under **Settings** → **General**, turn on **Notify me if a scheduled backup fails**. The app then tells you with a desktop notification when scheduled backups stop.
- Updates: updates come through your system's software updates. To hear from the app when a new version is available, turn on **Check for updates automatically** under **Settings** → **Updates**. To look now, select **Check Now**.

## Disk snapshots

A disk snapshot is a copy of a disk that does not change while the backup reads it, so files that change during a backup stay consistent. When `futo-backups-helper` is installed, the app reads folders on Btrfs, ZFS and LVM thin volumes from a disk snapshot, and removes the snapshot when the backup finishes. Folders on other filesystems, such as ext4 or XFS on a plain partition, are read as they are, so a file that changes during the backup can be saved partway through a change. Either way, the backup keeps your folders under their usual paths, so you restore them in the same way.

**Folders** shows how the app reads each folder, for example:

- "Read from a disk snapshot."
- "Read as it is: ext4 has no disk snapshots."
- "Read as it is: the storage pool is 85% full." An LVM thin pool that is nearly full is read as it is, so that a snapshot cannot fill it.
- "Read as it is: Btrfs quotas are turned on." Deleting a snapshot can stall a Btrfs disk with quotas, so the app does not take one.

A network or FUSE folder inside a folder that you back up, such as an NFS or SMB share, an sshfs mount or an rclone mount, is skipped. **Folders** shows it as, for example, "Not backed up: ~/nas is a network folder." After each backup it is listed with the other warnings on **Overview** and in **History**, and that backup does not delete old snapshots. To back up a network folder, add it as a folder of its own in **Folders**. It is then read as it is. If you do not want it backed up, exclude it, and the warning stops.

If the helper is not installed, **Settings** → **Disk snapshots** says "The disk snapshot helper isn't installed, so FUTO Backups reads folders as they are." Install `futo-backups-helper` to use disk snapshots. Disk snapshots need Linux 5.12 or later, which every supported distribution has.

To turn disk snapshots off, go to **Settings** → **Disk snapshots** and turn off **Back up from a disk snapshot**. The app then reads all folders as they are.

The app needs no password for disk snapshots of your own folders. The backup reads the snapshot with your account's permissions, so it can read only what you can read.

## Your recovery key

To see your recovery key, go to **Settings** → **Security** and select **Show Recovery Key**. To replace it with a new key, select **Change Recovery Key**. Before the app shows the key or changes it, it checks that it is you. This owner check uses `futo-backups-helper` and a polkit agent, which opens your system's authentication window. You can use your password there, or your fingerprint if your system supports it.

Full desktops usually start a polkit agent for you. Some minimal window managers need extra setup. If the helper or the agent is missing, you cannot change the key, and the app asks you to confirm before it shows the key. To set up the agent, see [no authentication window](/help/troubleshooting#no-authentication-window).

## Where your sign-in is stored

The app keeps your sign-in and your recovery key in your desktop's keyring, through the Secret Service. GNOME Keyring, KWallet and KeePassXC with its Secret Service integration all work.

If your computer has no keyring, the app stores them in `~/.local/state/futo-backups/secrets.json`, a file that only your account can read. It then says so on **Overview** and in **Settings** → **Security**: "Stored in a file, not a keyring". If you install a keyring later, the app moves your sign-in and key into it the next time it starts. See [keyring](/help/troubleshooting#keyring).

## Restore files

Open **History** and select a snapshot. To restore some files and folders, select **Browse Files** and select each item. To restore all of the snapshot, select **Restore All**. Then choose a folder for the restored files.

The restore does not overwrite files in that folder. If a name is already in use, the app adds a number to the restored copy, for example `Report 2.pdf`.

## Support mode

If FUTO support asks for detailed logs, go to **Settings** → **Diagnostics** → **Support mode** and select how many backups to record. Restores that you start while support mode is on are recorded too. Support mode turns itself off after those backups.

- To let support read the logs directly, turn on **Send logs to FUTO**. Each recorded run then shows a support code in **History**. Give this code to support.
- To keep the logs on your computer, leave **Send logs to FUTO** off. Select **Save Support Log** on the run in **History**, then attach the file to your support ticket.

File names in the logs are replaced by placeholders, unless you turn on **Include file names**. The logs never contain your files or your recovery key.

## Next

- [Your recovery key](/guides/recovery-key), which is the one thing you must not lose.
- [Restoring files](/guides/restore), worth reading once before you need it.
- [Getting help](/help/support), if something goes wrong.
