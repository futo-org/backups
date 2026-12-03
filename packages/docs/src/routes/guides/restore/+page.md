---
title: Restoring files
description: Get files back from a snapshot, roll an Immich server back, or rebuild a machine from scratch
order: 4
---

There are three ways to get data back, depending on how much you lost.

## Restoring some files

Open the backup, find the snapshot you want in **Snapshots**, and choose **Restore files…** from its menu.

In the **Restore files** window:

- **Files to restore.** Leave it empty to restore everything in the snapshot, or select **Select files instead** and pick individual files and folders by browsing inside the snapshot.
- **In-place restore** is on by default and puts files back exactly where they came from. Turn it off to choose a **Target** folder instead.

Select **Restore** and a progress window opens, the same as for a backup.

> [!WARNING]
> An in-place restore overwrites the current version of those files. If you are not certain, restore to a different folder and compare before replacing anything.

When you restore to a target folder, the original directory structure is recreated underneath it. A file backed up from `/source/photos/holiday.jpg` restored into `/source/scratch` lands at `/source/scratch/source/photos/holiday.jpg`.

### What a restore downloads

A restore downloads only what you selected, not the whole snapshot. Picking one folder out of a 2 TB snapshot downloads roughly the size of that folder, plus a little surrounding data that is stored alongside it and the folder listings needed to find it, most of which the app already keeps in [`/cache`](/getting-started/standalone#disk-writes-and-the-cache).

Leaving **Files to restore** empty selects everything, so the whole snapshot is downloaded.

With an in-place restore, files that already match the snapshot are left alone and not downloaded again. Restoring to an empty folder downloads everything you selected.

### If restore fails with a permissions error

If you mounted your data read-only with `:ro`, an in-place restore cannot write to it and will fail. Either restore to a writable folder instead, or remove `:ro` from that mount and restart the container.

## Rolling an Immich server back

Immich can go back to how it was at a chosen snapshot. On the snapshot, choose **Roll back all of Immich to this snapshot…** (shown in red), then tick the acknowledgement and select **Roll back Immich**.

This restores your files **and** the Immich database, and restarts the server as part of the process. Files that still match the snapshot are not downloaded again. Immich goes into maintenance mode while it runs. Anything added after that snapshot was taken is gone once it completes, so treat it as a last resort rather than a way to undo one deletion.

## Rebuilding a machine

If the machine is gone, the backups are not. They are on your account, encrypted with your [recovery key](/guides/recovery-key).

### Immich

1. Install Immich v3.4.0 or later again, following [update Immich](/getting-started/immich#1-update-immich). Do not create an admin account yet.
2. On the **Welcome to Immich** page, select **Restore From Backup** instead of **Getting Started**. Immich goes into maintenance mode.
3. When asked **Where would you like to restore from?**, choose **FUTO Backups**.
4. In **Import recovery key**, enter your existing recovery key in the **Recovery Key** field and select **Save**.
5. Choose **FUTO Backups** as where your backups are stored and connect the same FUTO Backups account.
6. Pick the backup, then the snapshot you want, and confirm. Wait for the files to finish restoring.
7. Immich then offers to restore its database from the most recent backup. Select **Continue** (or **Select another backup** to pick a different one), then confirm **Restore**. Immich restores the database and restarts.

> [!WARNING]
> Do not create an admin account and import your key in the normal backups setup instead. That connects the new server as a fresh one and starts a new first backup rather than restoring. If you have already done this, start again from a fresh Immich install.

### Standalone container

1. Install the app again, following [the standalone container](/getting-started/standalone).
2. When setup offers to create a key, choose **Import key** and enter your existing recovery key instead.
3. Connect the same FUTO Backups account.
4. Your existing backups appear. If one shows "Can't access, is your recovery key correct?", the imported key is not the one that made it.
5. Pick the backup, then the snapshot you want, and confirm.

The confirmation screen lists what the snapshot contains and lets you untick parts of it. Everything left ticked is downloaded, so on a new machine that is the whole snapshot unless you untick something. It also offers to restore the **backup configuration** itself, which brings back the backup definitions and schedules that machine had, so you do not have to set them up again. Files are restored to their original paths.

## Things restore does not do yet

- There is no preview of what will be overwritten before you start.
- There is no way to download a single file from the web dashboard. Restoring into a folder is the way to pull one file out.
- A restore in progress cannot be cancelled from the interface.
- Snapshot deletion is immediate and permanent, with no recycle bin.
