# FUTO iPhone backup prototype

This command-line experiment preserves a completed Apple computer backup as one versioned folder. It supports capture with libimobiledevice, import of an existing backup, and archiving and recovery through the Linux FUTO CLI. It does not install anything on the phone or send a restore command to it.

**Keep an independent copy.** The device protocol and a physical restore still need validation. A successful verification means that the recovered tree has the same file names, directory structure and bytes as the staged copy. It does not prove that Apple can decrypt or restore the backup.

## What the demo exercises

- The released Linux CLI 1.42.0, bundled restic and restic-proxy run in an isolated Docker container against a temporary in-memory API and REST store. No production account is involved. The store and test keys disappear when the container exits.
- The layout test imports two synthetic MobileSync directories with binary plists and opaque placeholders. It checks both snapshots after deleting the staging copy. These fixtures contain no Apple encryption material and cannot restore a phone.
- The simulator test builds a SwiftUI journal app in Xcode. A disposable iPhone 17 running iOS 26.5 saves two revisions of a SQLite database plus a random 64 KiB attachment. The test stops the app and copies only its own Documents files using simctl. Linux restores both versions by full snapshot ID. A fresh installation receives the first version and opens the database read-only. The script checks the reported revision and attachment hash and saves screenshots.
- Simulator access to the test app's sandbox does not exist on a stock iPhone. The simulator test exercises data recovery separately from Apple's MobileBackup2 protocol.

## Reproduce without a phone

Use Python 3.9 or later. On Linux, use Docker with a local Ubuntu 24.04 image containing Python 3, glibc, OpenSSL 3 and the normal CLI dependencies. The default is the project's packaging image. Set `IMAGE` to override it. Supply the actual published executable next to its `Helpers/` directory. Run these from this directory.

```sh
python3 -B -m unittest discover -s tests -v
tests/run.sh /usr/lib/futo-backups/futo-backups-cli
```

For the full demo, provide a trusted Mac SSH alias with Xcode and the iOS 26.5 runtime already installed, and a new output directory. The script creates a temporary simulator, deletes it on exit and leaves existing simulators alone. It needs several GiB of free space on the Mac.

```sh
tests/simulator.sh /usr/lib/futo-backups/futo-backups-cli mac ./journal-results
```

Compare `one.png`, `two.png` and `recovered.png` in that directory. The journal should go from “The ridge” to “The descent” and back to “The ridge”.

## Physical device trial

Start with a spare phone and test data. Keep the Apple backup password and the FUTO recovery key separately. Both are necessary. Apple controls what enters the backup. App Store binaries and data already synced to iCloud can be omitted. Some apps will require a new login. See [Apple's backup contents](https://support.apple.com/en-us/108771) and [encrypted backup instructions](https://support.apple.com/en-us/108353).

Use an encrypted local volume with enough room for the previous backup, a separate staging copy, and changes. A full verification restore needs another copy. The workspace must be private (0700), owned by the caller and outside the source. Use one workspace per device. Avoid sharing this folder with other backup jobs. Metadata such as device names can be readable even when the Apple payload is encrypted.

### A. Import an existing backup

First archive a completed, encrypted backup in Finder or Apple Devices. Use [Show in Finder or Show in Explorer](https://support.apple.com/en-us/108809) to locate the individual folder containing Info.plist, Status.plist, Manifest.plist and Manifest.db. The source is read only. An external disk is helpful on a Mac with little free space.

```sh
python3 iphone.py import /path/to/private-workspace "/path/to/individual-device-backup"
python3 iphone.py verify /path/to/private-workspace/ready
```

The importer checks finished status, device identifiers, encryption flags, key metadata, an opaque modern manifest and the presence of a payload. It compares the source before and after copying with the copy itself. It rejects links and special files. It does not decrypt, parse or repair the encrypted database.

### B. Capture over USB or Wi-Fi

Install [libimobiledevice](https://github.com/libimobiledevice/libimobiledevice) 1.4.0 tools on the capture host. Linux also needs a working usbmuxd service for USB. On macOS include the Homebrew bin directory in PATH. Pair the phone over USB with this host and approve Trust. Enable encrypted local backups beforehand with Finder or Apple Devices. The prototype checks the setting and never prompts for an Apple password or changes phone settings.

```sh
python3 iphone.py devices
python3 iphone.py capture /path/to/private-workspace --udid DEVICE_ID
```

For Wi-Fi, enable Wi-Fi sync for the paired device and confirm that the host exposes it through network discovery. Linux may need a [network-capable multiplexer](https://github.com/libimobiledevice/libimobiledevice/issues/1695) alongside usbmuxd. The network switch selects an already available device. It cannot pair an iPhone remotely.

```sh
python3 iphone.py devices --network
python3 iphone.py capture /path/to/private-workspace --udid DEVICE_ID --network
```

Expect an approval or passcode prompt on current iOS even after pairing. A timer can initiate a request, but [unattended completion is unreliable](https://imazing.com/guides/how-to-backup-iphone-automatically). A missing device, failed command, unchanged status or invalid new capture leaves the previous completed tree in place. A repeat capture copies the last tree first so idevicebackup2 can negotiate an incremental transfer. This trades disk space and I/O for failure isolation. Capture and import hash the entire backup.

### Archive and recover

On macOS the existing FUTO desktop app can be pointed at just the completed `ready` folder manually. Do not start a capture during an archive. Use the Linux CLI for the tested automated path. It requires root. Use a trusted copy of these scripts, a trusted PATH and a dedicated root-owned private directory. Never run code from a phone backup. If capturing on a separate host, securely copy the completed Apple backup folder to Linux and import it there.

After completing FUTO account setup, create a dedicated profile with only the ready directory, no default exclusions, manual scheduling and keep-all retention. Substitute actual paths and the full ID printed by archive. These commands use your configured account and may incur storage charges.

```sh
futo-backups-cli backup add phone --folder /srv/iphone/ready --no-default-excludes --schedule manual --retention never
python3 iphone.py archive /srv/iphone --backup phone
python3 iphone.py recover SNAPSHOT_ID /srv/recovered-phone --backup phone
python3 iphone.py verify /srv/recovered-phone/ready
```

For subsequent device captures on the same Linux host, `sync` runs capture followed by archive under one workspace lock. An archive failure leaves the finished capture available for retry with `archive`.

```sh
python3 iphone.py sync /srv/iphone --udid DEVICE_ID --backup phone --network
```

Use a new output path for each recovery. The tool compares the SHA-256 tree digest against the record in the snapshot. For an independent check, retain the original capture digest separately. If recovery fails, treat the output as incomplete and keep the original. A successful recovery produces `ready/MobileSync/Backup/<device-id>/`. Only that inner device folder belongs in Apple's backup location. Preserve any existing backup and use a separate test account and spare device to check Finder discovery and [Apple's restore procedure](https://support.apple.com/en-us/118105). Restoring an iPhone can replace existing data.

## Remaining validation

Check a real USB capture, a later network capture, cancellation during approval, disconnection mid-transfer, and an encrypted restore to a spare phone. Compare changed and unchanged documents in supported apps. Measure storage growth and upload volume with a large backup before choosing a retention policy. The current implementation keeps all remote snapshots and performs multiple full reads. It has no automatic cleanup policy for interrupted temporary directories or partial restores.
