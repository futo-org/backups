# FUTO Devices for Linux

This is a test build for a trusted Linux machine on your home network. It asks a paired iPhone or iPad for an encrypted Apple computer backup and saves it to a FUTO Devices repository. It automatically caches encrypted data on the Linux server while space permits. A Mac is unnecessary during capture. Restoring to hardware still uses Finder on macOS or Apple Devices on Windows.

The server starts each backup. Apple controls which files it sends and can ask for the device passcode, including during scheduled runs. A computer backup can omit data already synced to iCloud, payment information and credentials that apps restrict to one device. Check a real restore before relying on this as your only backup.

## Bundled in FUTO Backups

On Linux, choose **iPhone & iPad Backups** in the desktop menu or run `futo-backups-devices open` from the CLI package. The user service keeps the dashboard on loopback and stores private data in `$XDG_DATA_HOME/futo-backups/devices` (normally `~/.local/share/futo-backups/devices`). The credential key lives under `$XDG_CONFIG_HOME/futo-backups/device-keys` (normally `~/.config/futo-backups/device-keys`). Install the distribution’s usbmuxd package. Opening the dashboard enables the user service at login. To stop it and disable automatic startup, run `systemctl --user disable --now futo-backups-devices.service` while backups are idle.

In the standalone FUTO Backups container, use the built-in database and choose **Devices**. Setting `YUCCA_DATABASE_URL` disables device backups. Bind the host's usbmuxd socket to `/var/run/usbmuxd` in the container. The device service listens on a private Unix socket behind the main app's session checks. Keep authentication enabled. Device state and exports live in `/data/devices`. Changes to bandwidth limits and quiet hours apply to active uploads. New transfers pick up the current connection and pack size preferences. Keep the key volume at `/var/lib/futo-device-keys` across container replacements.

See the [USB setup and recovery guide](../docs/src/routes/guides/apple-devices/+page.md). The Linux desktop app and standalone FUTO Backups container share their FUTO Cloud sign-in with the dashboard. Sign in and out in the main app. The dedicated device server and Linux CLI-only installation have their own sign-in. They leave the dedicated server's volumes untouched. Never schedule the same device in two installations at the same time.

## Install the dedicated server

Use a Linux Docker Engine host with Docker Compose v2 or newer, a USB port, and access to the device's local network. The archive includes both images for the CPU architecture in its name. The source build has targets for amd64 and arm64. Only amd64 has been exercised.

1. Extract the Linux archive and change into the extracted directory. For a source build, use `packages/device-server` in the full backups checkout.
2. Optionally create a `.env` file in that directory with `TZ=Europe/London`, `FUTO_PORT=8765` or `FUTO_TEMP_SIZE=1g` on separate lines. The defaults are UTC, port 8765 and a 1 GiB limit for temporary in-memory files.
3. Start Docker and run `./install`. The packaged installer checks the image archive and loads it locally. The source installer builds from the pinned sources.
4. Run `./open-dashboard` as a user with Docker access. On a graphical Linux desktop this opens the browser. In a terminal without a display it prints a one-use link. The link expires in five minutes and the unlocked tab lasts up to twelve hours. Lock the tab from the FUTO Cloud menu.

The dashboard binds to the Linux host at `127.0.0.1:8765`. For a NAS, forward that port over SSH from your computer, for example with `ssh -N -L 8765:127.0.0.1:8765 user@server`. Open the server's one-use link on that computer. Use the same local port as the server. Keep the dashboard and device socket off the public internet.

## First backup

1. Sign in to FUTO Backups. On the dedicated server, select **Sign in**, follow the FUTO Cloud link and verify that the displayed codes match.
2. Connect the unlocked Apple device by USB to this Linux computer. Use **Add device** and **Pair device**. Approve Trust on the device. Retry Pair if the approval prompt took a while. Pairing on a Mac does not pair this server.
3. If the device already uses Apple backup encryption, keep its existing password. Otherwise choose **Enable encryption** over USB and save that password separately. The Apple password protects the backup contents and the FUTO recovery key opens the cloud repository. Recovery requires both.
4. Choose **New repository** on this device and confirm its recovery key. Keep the key outside the server, labelled with the device name. If a repository already exists, choose **Unlock repository**. Each device has a separate destination, even if two devices have the same name.
5. Start **Back up now**. Wait for a completed run and a new recovery point. The first run requests a full backup. Subsequent runs use the latest compatible completed snapshot for that device. The device can still request a full transfer. The server keeps all recovery points by default.

To try Wi-Fi, open the device menu while connected by USB and enable Wi-Fi sync. Leave the device on the same subnet, unplug it while idle and refresh. Wait for a Wi-Fi badge before starting. USB is preferred when both links are available. A transfer cannot change device transport in progress. A lost device connection requires a new attempt. Short cloud interruptions use automatic retries. Wait for the dashboard to say you can disconnect or for a completed recovery point. An unfinished transfer is never used as the next incremental baseline.

## Automatic cache and interrupted uploads

The server opens the cloud repository before requesting a device backup. It loads the index and any previous device manifest so Restic can reuse unchanged content. The dashboard shows free space on the Docker `data` volume. **Cache settings** lets you turn off automatic caching for future runs.

- As the device sends data, the server saves each encrypted pack locally and uploads it in the background. The dashboard shows bytes received from the device, bytes retained on this server and bytes confirmed in FUTO Cloud. Cached and uploaded data overlap. Compression, deduplication and encryption can make these counts differ. The upload percentage appears once the final size is known.
- Cloud failures during caching do not block new local writes. The server retains uploaded packs until the recovery point is verified. If device capture stops early, uploaded packs may remain unreferenced until repository maintenance. No incomplete recovery point is published.
- By default the server keeps 5 GiB free. It checks space before each new encrypted data file. If space is already low, the backup streams directly. If a file would cross the reserve during capture, new files stream to FUTO Cloud for the rest of that run. Earlier files stay cached. The iPhone or iPad stays in the same session.
- Once the device finishes and the server validates and saves the capture, you can disconnect it. An upload failure at this point leaves the cache on the server. The dashboard shows the next retry and offers **Retry now**. Retries start after one minute and double up to an hour. **Pause upload** keeps the saved data until you select **Resume upload**.
- Restarting the container preserves completed captures in the `data` volume. Reopen the original repository after signing out. A device with a pending upload cannot start another backup until the upload finishes. The server skips data already uploaded, verifies the files referenced by the backup, publishes the recovery point last and checks the cloud snapshot before clearing the cache.
- This cache holds new encrypted Restic data. An incremental backup can still depend on files in the repository. Keep the Docker volume and the original repository intact while an upload is pending. Avoid pruning the repository during this time. Cloud access is required to start, read any uncached data requested by the device and stream overflow. A prolonged outage during overflow can interrupt capture. An interrupted device capture requires the device again.

For a smaller host, set `FUTO_CACHE_RESERVE_BYTES` in `.env` to change the free-space target. The default is `5368709120`. Optionally set `FUTO_CACHE_LIMIT_BYTES` to cap cached data per backup. Zero means there is no additional cap. Allow some room for the small encrypted index, snapshot and server records even after data starts streaming. Docker checks the filesystem backing the volume. On a machine with a Docker VM or an external storage quota, set a conservative limit if its reported free space exceeds the physical space available.

## Schedules and recovery

Each paired device starts on Manual. Select its schedule to choose a daily time in the server's time zone. An online device is eligible once after that time for the rest of the day. A successful manual run after that time also satisfies the schedule. The server serializes jobs, records scheduled attempts across restarts and only runs them against their selected repository. The dedicated server clears schedules on sign-out. With a shared sign-in, schedules pause until the original account and repository are available again. If the device is locked or approval times out, check Activity and retry manually.

Opening a repository for recovery leaves each device’s backup destination unchanged. Older shared repositories remain available for recovery and for finishing existing uploads. Create a new repository per device before starting new captures and update old schedules.

Use **Recovery points → Refresh** to fetch the current repository list of snapshots. **Export** restores one snapshot to the Linux exports volume and verifies it with restic. Make room for a full copy before exporting. **Export ready → Download ZIP** streams the verified Apple backup to the browser. The archive contains `MobileSync/Backup/<device-id>`. Keep the encrypted contents intact. Extract and copy that device folder into the computer's MobileSync Backup directory, preserving any existing backups. On a Mac that directory is `~/Library/Application Support/MobileSync/Backup/`. Use Finder or Apple Devices to select and restore the backup with its Apple password. Exported folders remain in the Docker volume until removed by its administrator.

## Credential storage

The dedicated server uses the private `keys` volume at `/var/lib/futo-device-keys`. An embedding host can set `FUTO_DEVICE_KEY_DIR` to a private directory outside the data volume. An embedded service started directly by a user defaults to `$XDG_CONFIG_HOME/futo-backups/device-keys` or `~/.config/futo-backups/device-keys`. Keep the key directory private and separate from the data volume. Restore the matching key directory with the data when moving an installation.

## Operations

- The discovery container uses netmuxd 0.4.4 with host networking, USB bus access and a private Unix socket. Keep the host and discovery image trusted. If a host USB daemon already manages the device, avoid running competing managers. A charge-only cable, unapproved trust, client isolation, blocked multicast or a different subnet can prevent discovery. Check USB first.
- The dashboard runs without root privileges and has no USB bus mount. The `pairing` volume holds Linux's trusted-device state. The `data` volume holds job history, encrypted credentials and unfinished uploads. The dedicated server keeps the key for those credentials in a separate `keys` volume. Keep both volumes across upgrades and restrict access to them. The integrated dashboard receives the host session over a private pipe and keeps it in memory. These volumes and `exports` need encrypted host storage and restricted Docker access. The server does not store the Apple backup password. Avoid sharing dashboard links, device codes or keys.
- If a backup reports that local storage is full, check free space on the data volume and compare it with `FUTO_CACHE_RESERVE_BYTES`. A low `FUTO_CACHE_LIMIT_BYTES` can also leave too little room for metadata, even when streaming. If Apple metadata or restic work files fill the temporary filesystem, increase `FUTO_TEMP_SIZE`.
- Set the server time zone before scheduling. To change settings, update `.env` and use `docker compose up -d` while idle.
- Check container status with `docker compose ps`. Stop with `docker compose down`. The normal stop preserves the named volumes. Deleting volumes removes trust, configuration and local exports. Never remove a volume as a routine update step.

## Development

Build from this directory using `docker compose build`. Run the isolated integration suite with the following commands from the source checkout.

```sh
docker build --target test -t futo-devices:tests -f Dockerfile ../..
docker run --rm --network none --cap-drop=ALL futo-devices:tests
```

The test image runs the streaming fixtures, Go checks with race detection and a local simulated cloud with the packaged proxy and restic. It has no access to USB or the live service. The checks cover cache pressure, interrupted uploads, restart recovery without a device, incremental capture, refusal of unencrypted inputs, cancellation, scheduling, deduplication, pruning, verified restore, download and account reconnection. They cannot verify hardware trust, the iPadOS approval prompt, real Wi-Fi transfers, live uploads or a physical device restore.

The dashboard browser tests use the workspace’s Playwright installation and simulated API responses. After installing the workspace dependencies and Playwright browsers, run `node --test tools/dashboard.test.cjs` and `DEVICE_BROWSER=firefox node --test tools/dashboard.test.cjs` from this directory. The tests use a non-local HTTP origin to cover browsers that restrict clipboard access. They never open a live repository.

Build an offline archive with `./package /path/to/output`. This saves Docker images only. Docker volumes and personal settings stay on the host.

The device transport uses [libimobiledevice](https://github.com/libimobiledevice/libimobiledevice) and [netmuxd](https://github.com/jkcoxson/netmuxd/releases/tag/v0.4.4). The streaming helper uses [FUTO's build of restic](https://github.com/futo-org/restic/tree/520db2dd422dfb223e974d75866d7e200f2ac0be). The dashboard includes DM Sans under the SIL Open Font License.
