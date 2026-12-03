---
title: Known issues with SMB and NFS
description: Mount options that speed up backups from a network share, and setups that make every backup read every file again
order: 3
---

Backing up folders that live on a file server works, but each file the app checks costs at least one round trip to the server. On a library with millions of files those round trips are most of a backup, so the way the share is mounted matters more than usual.

These issues are about the machine that runs the app mounting a share, then passing that folder into the container with `-v`. They are not about storing backups on a share.

## Mount options for a faster scan

On every run the app checks each file for changes. Two mount options remove most of the round trips that check makes:

- **`nouser_xattr`** (SMB only) stops the app reading each file's extended attributes, which is a separate request per file. Extended attributes are then not included in your backups. Few files on a share use them.
- **`actimeo=30`** (SMB and NFS) lets the machine reuse a file's details for 30 seconds instead of asking the server again. A file changed on the server during that window can be seen up to 30 seconds late, which is harmless for a nightly backup but can confuse other programs that use the same mount to coordinate.

Together they made the scan about four times faster in our tests. For SMB, in `/etc/fstab`:

```
//nas/photos  /mnt/photos  cifs  credentials=/etc/nas-credentials,ro,nouser_xattr,actimeo=30  0  0
```

For NFS:

```
nas:/export/photos  /mnt/photos  nfs  ro,actimeo=30  0  0
```

Remount the share for the options to apply, then restart the container. If the file server itself struggles during backups, lower [`RESTIC_WALK_CONCURRENCY`](/getting-started/standalone#folders-on-a-network-share).

## Every backup reads every file again (SMB)

**Symptom:** backups of an SMB share never get faster than the first one. Every run reads all of the data again, even though almost nothing new is uploaded.

**Cause:** to tell that a file has not changed, the app compares its details with the previous backup, including its inode number, a number the file system uses to identify a file. Linux normally uses the inode numbers the file server reports. If the same folder appears twice on the share with the same inode numbers, Linux decides the server's numbers cannot be trusted and stops using them for the whole mount. It makes up its own instead, and those change every time the share is mounted. Every file then looks new on every run.

Folders show up twice when the share contains:

- a **cloned dataset or snapshot**, such as a ZFS clone or a Btrfs snapshot exposed inside the share, which shares inode numbers with its original;
- a **symlink to a folder** that the server follows, so the same folder is reachable by two paths.

To confirm, look in the kernel log of the machine that mounts the share:

```bash
sudo dmesg | grep -i serverino
```

A line such as `Autodisabling the use of server inode numbers on \\nas\photos` means you are affected.

**Fix:** hide the duplicate folders from SMB clients on the server with `veto files` in the share's section of `smb.conf`. Entries are folder or file names, separated by `/`, and match at any depth in the share, so pick names that are not used elsewhere. Wildcards work:

```ini
[photos]
  path = /tank/photos
  veto files = /photos-clone/old-library-link/
```

Reload Samba, remount the share on the machine running the app and restart the container. The next backup reads every file once more, because the inode numbers have changed again; after that runs are fast. If you do want a cloned folder in your backups, share it separately and mount it as its own folder.

## Switching between SMB and NFS

Mounting the same share over NFS instead of SMB, or the other way round, makes the next backup read every file again in full. The two protocols report file details differently, so every file looks changed. Nothing is uploaded twice, because the data is already stored, but that one run takes about as long as reading the whole library. Runs after it are back to normal.

Keep the folder mounted at the same path inside the container when you switch, for example `/source/photos`. A different path is a different folder to the app, so you would also have to pick the folders again in the backup's settings.
