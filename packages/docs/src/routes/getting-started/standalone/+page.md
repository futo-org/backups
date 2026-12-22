---
title: Set up the standalone container
description: Run FUTO Backups as a single Docker container and back up folders from any machine
order: 3
---

The standalone app is a single container that backs up folders from the machine it runs on. Use it for a homelab server, a NAS or a desktop, with or without Immich.

> [!NOTE]
> The interface for the standalone app is unpolished and has some rough edges. You are seeing it early because the beta is early.

Before you begin, make sure you have [joined the beta](/getting-started/beta) and can sign in at [backups.futo.cloud](https://backups.futo.cloud).

To save an encrypted iPhone or iPad backup over USB, see [Back up an iPhone or iPad](/guides/apple-devices).

## Run it

```bash
docker run -d --name futo-backups \
  --restart always \
  -p 127.0.0.1:22676:22676 \
  -v "$HOME/.yucca:/data" \
  -v futo-backups-device-keys:/var/lib/futo-device-keys \
  -v futo-backups-cache:/cache \
  --tmpfs /tmp:size=1g \
  -v /my/important/data:/source/important-data:ro \
  ghcr.io/futo-org/backups/standalone:v1
```

Then open http://localhost:22676.

Or with Compose:

```yaml
# compose.yml
name: futo-backups

services:
  backups:
    image: ghcr.io/futo-org/backups/standalone:v1
    ports:
      - 127.0.0.1:22676:22676
    volumes:
      - data:/data
      - cache:/cache
      - device-keys:/var/lib/futo-device-keys
      # the folders you want to back up
      - /my/important/data:/source/important-data:ro
    tmpfs:
      - /tmp:size=1g
    restart: always

volumes:
  data:
    name: futo-backups-data
  cache:
    name: futo-backups-cache
  device-keys:
    name: futo-backups-device-keys
```

```bash
docker compose pull
docker compose up -d
```

## Optional iPhone and iPad backups

Use the built-in database for device backups. Setting `YUCCA_DATABASE_URL` disables **Devices** even with just one container. The USB connection and the key volume belong to a single host, so replicas cannot take over device backups.

On Linux, install and start `usbmuxd` on the host. Connect the device over USB and check that `/var/run/usbmuxd` is a socket. The container user needs permission to connect to it. Add `--mount type=bind,src=/var/run/usbmuxd,dst=/var/run/usbmuxd` to Docker Run or add the following entry under the service’s existing `volumes` in Compose.

```yaml
- type: bind
  source: /var/run/usbmuxd
  target: /var/run/usbmuxd
  bind:
    create_host_path: false
```

Keep dashboard authentication enabled. Open **Devices** to use the app’s cloud account. Each device has its own repository. The encrypted capture cache and exports use `/data/devices`. Allow space for a full device backup if you want to retry uploads after disconnecting the device. Exports need space for another full copy.

Keep the separate `/var/lib/futo-device-keys` volume from the examples when replacing the container. It holds the key that protects saved device repository credentials. Restrict access to both volumes and keep your recovery keys outside Docker.

## What to mount

| Mount | Purpose |
| --- | --- |
| `/data` | The app's own state: its database, settings and your encryption key. Never delete this volume |
| `/var/lib/futo-device-keys` | The key for saved device repository credentials. Keep this volume when replacing the container |
| `/cache` | Working files that make later backups faster. Safe to delete: the app rebuilds it on the next run. See [disk writes and the cache](#disk-writes-and-the-cache) |
| `/source/...` | The **source** of your backups: the folders you want backed up. Add one mount per folder |
| `/backends/...` | Optional. A **destination**: a local disk to store backups on, such as an external drive |
| `/tmp` | Scratch space for data on its way to storage. The examples put it in memory; see [disk writes and the cache](#disk-writes-and-the-cache) |

The app can only see what you mount into it, so add a `-v` line for every folder you want to back up. The names under `/source` are yours to choose. When you pick folders in the app you will browse to them there.

> [!NOTE]
> Earlier versions of this guide mounted the folders to back up under `/target`. The name was never special to the app, so if your backups already use `/target` paths, keep the mounts where they are. Moving a mount changes the paths your backups point at: you would have to pick the folders again, and the next run reads every file again in full.

> [!WARNING]
> The example mounts your data read-only with `:ro`. That is the safe default and backups work fine, but restoring files back to their original location will fail. Drop `:ro` if you want to restore in place. You can always restore to a different folder instead.

If you would rather keep the app's state in a named volume than a folder in your home directory, use `-v futo-backups-data:/data`.

> [!CAUTION]
> Deleting the `/data` volume does not just reset your settings. Your encryption key lives there, and without it your existing backups can never be read again, wherever they are stored. Save your [recovery key](/guides/recovery-key) somewhere outside the container as soon as setup gives it to you.

## File permissions

The app runs as user and group `1000`. If the folders you mount belong to someone else and are not readable by everyone, backups finish with warnings that files couldn't be read. Set `PUID` and `PGID` to the user and group that own your files, which `id` shows on the host:

```yaml
services:
  backups:
    environment:
      PUID: 1001
      PGID: 100
```

With `docker run`, add `-e PUID=1001 -e PGID=100`. Both must be numeric ids; the container refuses to start otherwise. At startup the container automatically gives that user ownership of `/data`, `/cache` and `/var/lib/futo-device-keys`, including files a previous user wrote. It leaves your source folders alone.

If you use Docker’s `--user` option, prepare the volumes before starting the container. Make `/data` and `/cache` writable by the selected user. Set the owner of `/var/lib/futo-device-keys` and its contents to the same UID and set the directory mode to `0700`. Keep any existing key file private and readable by that user.

## Time zone

Schedules run in the container's time zone, which is UTC unless you set `TZ` to an [IANA time zone name](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones):

```yaml
services:
  backups:
    environment:
      TZ: Europe/Berlin
```

With `docker run`, add `-e TZ=Europe/Berlin`. The app shows the time zone next to schedule times, so you can check it took effect. If the name is not recognised, the container logs a warning at startup and schedule times are shown without a time zone. Restart the container after changing `TZ`.

## Disk writes and the cache

Two places take most of the app's writes to local storage.

**Data on its way to storage.** Before uploading, the app packs new data into chunks of roughly 16 MB and writes each one to `/tmp`, deleting it once it is sent. Every byte that gets uploaded passes through there once; unchanged files are not uploaded again, so they do not. Without a mount of its own, `/tmp` is part of the container and lives on the host's disk where Docker keeps its data, so a 1 TB first backup also writes about 1 TB to that disk. The examples above mount `/tmp` as `tmpfs`, which keeps it in memory instead. At any moment it holds about one chunk per upload connection, usually a few hundred MB, so `size=1g` leaves plenty of room. If memory is tight, drop the line and accept the writes; do not set a much smaller size, or uploads fail when it fills up.

**`/cache`.** The app keeps a local copy of your backups' index and folder listings there, so that it does not have to download them on every run. It grows mostly with the number of files rather than their size: roughly 100 MB per million files, plus about 50 MB per TB of data, plus a little for every snapshot that changed something. A few GB is enough for most libraries. It is written mostly on the first backup and after that only when things change, and it is safe to delete at any time; the next run downloads what it needs again.

> [!WARNING]
> SD cards and eMMC, such as the built-in storage of a Raspberry Pi or a small NAS, wear out under sustained writes. If Docker keeps its data on one, the first backup alone writes your whole library to it unless `/tmp` is a `tmpfs`. Keep the `tmpfs` line, and put `/cache` on an SSD or hard drive, for example `-v /mnt/ssd/futo-backups-cache:/cache`.

## Folders on a network share

If the folders you mount live on an NFS or SMB share, most of a backup is spent waiting on the network while the app checks each file for changes. To hide that wait, the app checks up to 64 files at once. Mount options make a large difference too, and some setups make every backup read every file again; see [known issues with SMB and NFS](/help/network-shares). If your file server struggles while a backup runs, set `RESTIC_WALK_CONCURRENCY` lower:

```yaml
services:
  backups:
    environment:
      RESTIC_WALK_CONCURRENCY: 16
```

With `docker run`, add `-e RESTIC_WALK_CONCURRENCY=16`. Lower values put less load on the file server but take longer; `1` checks one file at a time.

## Use your own PostgreSQL

Setting `YUCCA_DATABASE_URL` disables iPhone and iPad backups. Finish any pending device uploads before switching databases and keep the original data and device key volumes.

By default the app keeps its database inside `/data`. To keep it in a PostgreSQL server you run instead, set `YUCCA_DATABASE_URL`:

```yaml
services:
  backups:
    environment:
      YUCCA_DATABASE_URL: postgres://backups:password@db.example.internal:5432/backups
```

Add `?sslmode=require` to the URL if your server expects TLS. Point it at the primary directly, such as the `-rw` service of a CloudNativePG cluster, not at a read replica or a connection pooler in transaction mode.

With PostgreSQL, the database holds your settings and your encryption key, not `/data`. Back up the database with your server's own backup tooling, because backing up the app's state folder no longer includes it.

### Run several copies

With `YUCCA_DATABASE_URL` set, you can run more than one copy of the container against the same database, for example several replicas of a Kubernetes Deployment behind one Service. Every copy serves the web app and the API. One copy at a time runs backups and schedules. If it stops, another takes over, usually within seconds and within about half a minute if its machine goes down. A backup that was running on the stopped copy is marked incomplete and runs again at its next scheduled time; backups still waiting their turn are kept and run on the new copy. A database failover interrupts the running backup the same way.

Every copy must see the same files:

- The same `/data`, on a volume they can all write to at once, such as a ReadWriteMany volume. Backup logs are written there.
- The same folders under `/source` and `/backends`, at the same paths, because any copy may end up running a backup.

`/cache` can stay separate for each copy.

## Ports and access

The container listens on port 22676. The examples bind it to `127.0.0.1`, so it is reachable only from the machine it runs on. That is deliberate: **the app has no password of its own until you connect a FUTO Backups account**, and anyone who can reach the port before then can configure it.

Once an account is connected, the app requires you to be signed in. Scripts can use an [API key](/guides/api-keys) instead. If you need to turn that off, set `YUCCA_DISABLE_AUTH=true`, but then do not expose the port beyond localhost.

To reach the app from another machine, put it behind something that provides authentication, such as a reverse proxy or a VPN, rather than publishing the port directly.

Port 22677 serves [restic endpoints](/guides/restic-endpoints) and only needs publishing if you use them.

## Back up other machines with restic

The container can also be a restic server for other machines on your network: each **restic endpoint** gets its own credential and forwards to a repository in your FUTO account. Publish port 22677 and see [restic endpoints](/guides/restic-endpoints).

## Back up databases

Do not point a backup at the data folder of a running database: a copy of files that change while they are read is often not restorable. Back up a dump instead. [Backing up databases](/guides/databases) has examples for PostgreSQL and MySQL.

## First run

Open the app and it walks you through setup. Some of the wording mentions Immich and a subscription even when you are not using either. That is a known rough edge; the steps still apply.



1. **Telemetry.** To continue setup during the beta, you must agree to share FUTO Backups diagnostics. Pausing schedules does not stop diagnostics. To stop sending diagnostics from this installation, stop the container with `docker compose stop backups` or `docker stop futo-backups`, depending on how you started it. Telemetry does not collect your files or recovery key.
2. **Save your recovery key.** Your backups are encrypted with it and FUTO cannot recover it for you. Read [your recovery key](/guides/recovery-key) before continuing.
3. **Connect your FUTO account.** This is where your backups will be stored.

After that you land on the dashboard, with **Backups**, **Schedules**, **Restic Endpoints** and **Configure** in the sidebar.

## Updating

```bash
docker compose pull
docker compose up -d
```

Run both again each time you want to update. With plain `docker run`, pull the image and recreate the container.

## Next

- [Your first backup](/getting-started/first-backup) walks through creating one and running it.
- [Your recovery key](/guides/recovery-key), which is the one thing you must not lose.
