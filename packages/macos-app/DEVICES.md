# FUTO Devices for Mac

Choose **Devices** in the FUTO Backups sidebar or **iPhone & iPad Backups** in the menu bar. The optional FUTO Devices app opens the same workspace. Both use the same device library, preferences and schedules. Quit the app currently managing the library before opening it in the other. The integrated workspace uses the account signed in to FUTO Backups. The optional FUTO Devices app has its own sign-in. Each iPhone and iPad has its own repository and recovery key.

Keep an independent backup during testing. A matching digest proves that the files survived the round trip. Only a real device restore can confirm that iOS accepts them. Apple [decides which data is included](https://support.apple.com/en-us/108771). Apps may need to be downloaded again and some logins are device-bound. A computer backup does not clone the operating system.

## First backup

1. Choose your destination. For streaming, sign in under **FUTO Cloud**, open or create a device repository and save the recovery key separately. For local backups, open **Settings** and choose a parent folder on an encrypted APFS drive. The app creates a private folder called **FUTO Devices** inside it. Switching libraries leaves the old one where it was. The default is in your user Library under Application Support.
2. Connect via USB, unlock the device and approve Trust. In Finder select **Encrypt local backup** and save the [Apple backup password](https://support.apple.com/en-us/108353) separately. Finish any Finder backup before starting a capture.
3. In **Devices**, choose **Stream to Cloud** or **Save Locally**. Approve the prompt on the device if required. The menu next to Schedule can start a fresh full backup to either destination if the previous copy is unusable. Alternatively, choose **Import Finder Backup** and select the individual [Finder backup folder](https://support.apple.com/en-us/108809) containing Info.plist. macOS may require Full Disk Access for Finder’s protected directory.
4. Check **FUTO Cloud** for the finished snapshot. For local copies, choose **Verify** in **Backups** to check the complete file inventory. Names, dates and other Apple metadata may be readable locally even though the payload is encrypted. The app never asks for the Apple password and cannot validate it.
5. In **Schedule**, choose this Mac or the device’s cloud repository. Existing schedules remain local. A cloud schedule waits for that same repository to be open. Schedules make one attempt per device after the selected local time when the device is available. Closing the window leaves the menu bar app running. Quitting or shutting down the Mac stops scheduling. Enable **Open at login** to restart it at sign-in. Wi-Fi requires prior USB pairing, network discovery and the Finder Wi-Fi setting. iOS may still require a passcode. Check **Settings → Recent activity** for failures and retry manually.

## Connections

The device connection and cloud connection are independent. The Mac can change internet routes during a stream. When macOS reports a changed gateway, a changed interface list or a return from offline, the app asks the proxy to reopen its cloud connections. The app retries temporary storage failures with backoff. A prolonged outage or a device timeout can still end the backup.

For a wireless device backup, enable **Include paired devices over Wi-Fi** in the app and [Wi-Fi syncing in Finder](https://support.apple.com/en-gb/guide/mac-help/mchlada1d602/mac). Confirm Finder sees the device without a cable before starting. The app prefers USB when both are available. Keep that connection for the entire backup. Unplugging the cable during a USB backup ends the device session. Start a new run once the device is visible again.

## Storage and deduplication

Every recovery point describes the full backup at that time.

**Stream to Cloud** starts uploading encrypted data while the device transfer is in progress. **Settings → Cache encrypted uploads on this Mac** is on by default. The app keeps encrypted packs in the library while space permits and streams new files directly when caching would take free space below 5 GiB. The first run requests a full backup. Later runs start from the latest completed cloud capture for the same device and repository.

A successful capture needs a finished status and an encrypted manifest. If the upload then fails, keep the library and repository intact. Use **Resume Upload** in Devices to finish a saved capture, even after quitting and without the device. An incomplete device capture needs the device again. Restic can reuse previously uploaded packs. Only a published snapshot is a recovery point.

Allow space for the manifest, temporary packs and indexes. A slow network or quota failure can interrupt direct streaming. Cloud recovery and Finder export require space for the full restored files.

**Save Locally** keeps a full copy. A repeat local capture starts from a verified copy of the last USB or Wi-Fi capture for that device. The app requests an APFS clone so unchanged blocks can share space. When cloning is unsupported it copies the tree. It then lets the device negotiate an incremental backup. Imports and downloads are separate copies. A failed capture leaves the previous recovery point intact. A forced quit can leave a hidden staging directory.

For cloud backups, choose the device in **FUTO Cloud**, create its repository, and save and confirm its recovery key outside this Mac. For recovery on a new Mac, open the same repository with that key. A key saved in this app’s Keychain is independent of the regular Mac client. Signing out stops automatic uploads and keeps the recovery keys on this Mac.

Choose **Upload** on a local backup or opt in to uploading new captures to that device’s repository. Opening another repository for recovery leaves the upload destination unchanged. Older shared repositories remain available for recovery and unfinished uploads. For new backups, create a repository for each device and update any schedules that used the old repository. Finder imports always start locally. A failed upload can be retried from **Backups**. All local copies and cloud snapshots are kept until explicitly removed. Moving a local copy to Trash has no effect on the cloud.

The app preserves the Apple files as individual files. Restic scans these bytes, reuses matching chunks in the same repository, then compresses and encrypts new data for FUTO. Both the backup data and its index travel through the FUTO repository protocol. A full scan can take time even when the upload is small. A file rewritten with different ciphertext may add its entire size again. Different repositories cannot share chunks. Compression savings on already encrypted files are usually small.

**Processed** is the logical input size. **Added** is restic’s new data before compression, including tree metadata. Neither is a network byte counter. Actual disk usage, transfer and billed storage can differ. See [restic’s backup reporting](https://restic.readthedocs.io/en/stable/040_backup.html).

## Recovery

1. For a cloud snapshot, choose **Restore to Library**. The app restores to private staging, checks the Apple metadata and compares the SHA-256 inventory before publishing the new local copy.
2. Choose **Export for Finder** and select a parent folder with enough room. The app creates a fresh recovery directory, checks the copy again and reveals the device folder. It refuses to overwrite an existing export.
3. Archive any existing backup of that device in Finder. Preserve an independent copy. Place the complete exported device folder inside ~/Library/Application Support/MobileSync/Backup without merging or replacing existing files. Follow [Apple’s Finder restore instructions](https://support.apple.com/en-us/118105) and enter the original Apple backup password there. The app itself never erases a device.

## Developer build

Use macOS 26 or newer, Xcode 26 with Swift 6.2 or newer, mise, Go and pkg-config. The app bundles its own USB tools. The packaging scripts build pinned dependencies from source for each requested architecture. For device testing, run `mise run mac:devices` and launch the bundled app. An unbundled Swift executable cannot find the tools in the app’s Helpers directory.

The app builds its own **device-stream** helper. DeviceStream/prepare.sh uses an unmodified, pinned [restic source tree](https://github.com/futo-org/restic/commit/520db2dd422dfb223e974d75866d7e200f2ac0be), plus the Info.plist and sync notification functions from [libimobiledevice 1.4.0](https://github.com/libimobiledevice/libimobiledevice/blob/1.4.0/tools/idevicebackup2.c). Set RESTIC_SOURCE to an existing Git clone containing the pin for a local build. The helper uses the app’s authenticated loopback proxy and the same repository credentials as ordinary uploads. The original restic binary and the fork are unchanged.

From packages/macos-app run the following tasks. Set HELPERS_DIR to a directory containing the two FUTO Mac helper binaries when the regular Mac app is not installed in /Applications. The build copies both helpers and signs the copy locally. The resulting app is for local testing and has no notarization or updater.

    mise run mac:check
    mise run mac:devices-test
    mise run mac:devices

The device integration task needs Python 3.9 or newer and a free loopback port 9117. It uses synthetic data with an in-memory test service, temporary repositories and disposable keys. It tests deduplication after changing zero, one and sixteen MiB of opaque payload, then checks local uploads, direct streams, failed transfers, incremental retries, pruning, recovery and a simulated route change during a stalled upload. Only the test binary includes a simulated device. It never calls the device tools or accesses the real Keychain. The fixtures cannot be used to restore an iPhone.

Open **build/FUTO Devices.app**. The archive is **build/FUTO-Devices-Mac.zip**. The [Linux prototype](../../tools/iphone-backup/README.md) uses the original futo-iphone-v1 inventory, which remains supported. Streams use futo-iphone-v2 with an ordered SHA-256 digest per file so incremental captures can reuse unchanged content. Recovery recomputes every file digest and the full inventory before publishing a local copy.
