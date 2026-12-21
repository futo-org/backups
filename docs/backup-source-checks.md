# When a backup drive is missing

A disconnected volume can leave an empty directory where the files used to be. That directory is readable. Restic can store it successfully and a repository integrity check will pass.

The desktop apps and standalone image check the selected folders before starting restic and again before expiring snapshots. Each repository gets a private record in `backup-sources` beside the desktop settings or under the standalone state directory. The check uses filesystem and directory identities, including detected mount points within each source. The bundled restic-proxy runs the check locally, without starting a network listener.

If a check fails, **reconnect the original drive and retry**. A failure after the upload can leave a new snapshot, but that run does not start automatic retention. Restore from an earlier known good snapshot until the next complete backup.

## Intentional changes

- A new path can be selected in settings. Unchanged paths are still checked.
- For a deliberate replacement at the same path, pause backups and confirm the contents of **every** selected folder and the mounted drives. Move the specific JSON file named in the error out of the state directory. Run a manual backup and verify the result before resuming the schedule. Keep the old record until then.
- In standalone, keep the state volume persistent. Deployments embedding the SDK can set `YUCCA_SOURCE_GUARD` to the path of the bundled restic-proxy executable. The standalone image sets this automatically.

## Limits

The first clean backup establishes the reference. A genuinely empty new folder is valid. Check the mounts before that first run, after losing the settings volume, and after resetting the reference. A replacement that presents the same identifiers or a drive that disconnects and returns between checks can escape detection. A changed file identifier after recreating a directory can also require confirmation even on the same volume.

## A large drop in the amount backed up

A readable drive can still have missing files. Before automatic deletion, the apps compare each selected source to its last accepted backup. For one source they use the backup summary. For multiple sources they stream the new snapshot listing so that growth in one folder cannot hide a loss in another. This reads repository metadata and may add time to the end of the backup.

A source going from any files to none, losing at least half of 20 or more files, or losing at least half of 1 GiB or more triggers a hold. Small changes below these thresholds and gradual losses can escape detection. The first run and changed exclusion rules establish a new reference. Adding a folder gives just that folder a fresh start when the exclusion rules stay the same.

The affected snapshot can exist. The app reports the affected folders and keeps earlier snapshots. Repeated short backups leave the reference unchanged. Recover the missing files from an earlier snapshot into a separate directory, verify the contents, then put them back. A complete backup with the expected files releases the hold. If the deletions were intentional, pause the schedule, verify all sources and move **only the backup-sizes file named by the error** aside. Make and check a manual backup before re-enabling the schedule. Keep-all and write-once policies still apply. A manual prune can delete the older copies.
