---
title: Back up an iPhone or iPad
description: Save an encrypted Apple backup over USB and recover it from FUTO Cloud
order: 9
---

Use the Mac app, the Linux desktop app or the standalone container to back up an iPhone or iPad. You need a USB data cable and a computer the device trusts. Keep a separate backup while testing this feature. Apple decides which data is included. Some apps and logins will need to be set up again.

## Open device backups

- **Mac** — Choose **Devices** in the sidebar or **iPhone & iPad Backups** from the FUTO Backups menu bar icon. The optional FUTO Devices app shares the same library. Quit one before opening device backups in the other.
- **Linux** — Install your distribution’s `usbmuxd` package and connect the device. Choose **iPhone & iPad Backups** in the app menu. It opens a local dashboard in your browser. With just the CLI package, run `futo-backups-devices open` as your logged-in user in a systemd user session. It prints a private, single-use link for that computer. Opening the dashboard enables the device service at login. Keep the link private.
- **Linux over SSH** — Run `futo-backups-devices open` on the server and note the port in its private link. From your browsing computer, run `ssh -N -L <port>:127.0.0.1:<port> user@server`, replacing both instances of `<port>` with that number and `user@server` with your SSH destination. Keep the tunnel open and paste the full link into your local browser. The server chooses the port when it starts. For backups after logout, see [Keep schedules running](#keep-schedules-running).
- **Standalone container** — Use the built-in database and choose **Devices** in the sidebar. Setting `YUCCA_DATABASE_URL` disables device backups. To connect over USB, follow the steps below on the Linux host.

### Connect the container to USB

Install and start `usbmuxd` on the host. Connect the device and check that the socket exists at `/var/run/usbmuxd`. Add this bind mount under the existing service’s `volumes` in Compose, keeping the other volumes in place.

```yaml
- type: bind
  source: /var/run/usbmuxd
  target: /var/run/usbmuxd
  bind:
    create_host_path: false
```

For Docker Run, add `--mount type=bind,src=/var/run/usbmuxd,dst=/var/run/usbmuxd` before the image name. Recreate the container when backups are idle. The container user needs permission to connect to the socket. This gives the container access to devices managed by the host. Keep dashboard authentication enabled. No additional public port or privileged container is needed.

Keep both volumes from the [standalone setup](/getting-started/standalone) on protected storage. The volume at `/var/lib/futo-device-keys` holds the key for saved repository credentials. Device settings, unfinished uploads and exports live under `/data/devices`. If the host replaces the socket, recreate the container with the same data and device key volumes. The separate FUTO Devices server has its own volumes. Finish pending uploads there before switching.

## Make a backup

1. Unlock the device, connect it over USB and approve **Trust**. On Linux, choose **Add device** and **Pair device**.
2. Enable encrypted local backups in Finder on Mac or choose **Enable encryption** on Linux. If encryption is already on, keep the original Apple backup password.
3. Sign in to FUTO Cloud in FUTO Backups. The Mac and Linux desktop apps and the standalone FUTO Backups container use that account for device backups. If you use FUTO Devices on its own or have only the Linux CLI package, sign in on the device dashboard instead.
4. Choose the iPhone or iPad. Create its repository and save the recovery key with the device name, or unlock the existing repository with its key. **You need both the FUTO recovery key and the Apple backup password to recover the device.**
5. Choose **Stream to Cloud** on Mac or **Back up now** on Linux. On Mac you can also choose **Save Locally** for a local copy.
6. Keep the cable connected until the device transfer finishes. Check for a new recovery point before relying on the backup. Wi-Fi discovery is experimental. Unplugging mid-transfer interrupts the capture.

## When you have several devices

Each iPhone and iPad backs up to its own repository. Renaming a device leaves its destination unchanged. Opening another repository to browse recovery points does not redirect backups or schedules. Deduplication happens within each repository.

If you previously backed up several devices together, keep that repository and its key. You can still restore its backups and finish pending uploads there. For new backups, set up a repository for each device and review its schedule. The first backup to a new repository needs a full transfer.

## If the upload stops

The app uploads encrypted data as it arrives. It normally keeps a cache on the computer and switches to direct streaming to keep 5 GiB free. Received, cached and uploaded byte counts can differ because the repository reuses unchanged data. A completed capture with an unfinished upload can resume from the cache without reconnecting your device. Keep the original repository and cache intact. Choose **Resume Upload** on Mac. Linux retries automatically and offers **Retry now**. If the device transfer itself stopped early, reconnect and start a new backup.

## Keep schedules running

Keep the Mac app or standalone container running for scheduled backups. On Linux, opening the dashboard enables the device service for your user at login. By default, closing your last session, including SSH, can stop that service.

To run schedules on a Linux server while logged out, run `loginctl enable-linger` as the backup user. This starts that user’s systemd manager at boot and keeps it running after logout. Check with `loginctl show-user "$USER" -p Linger` and look for `Linger=yes`. If the server requires administrator approval, ask the administrator to enable lingering for that account. The setting applies to all of the user’s services.

## Recover a backup

Allow enough space for a complete copy. On Mac, choose **Restore to Library**, then **Export for Finder**. On Linux, open **Recovery points**, choose **Export**, then download and extract the ZIP. Preserve existing backups before placing the exported device folder in the computer’s MobileSync backup directory. Restore with Finder on Mac or Apple Devices on Windows and enter the original Apple backup password there.
