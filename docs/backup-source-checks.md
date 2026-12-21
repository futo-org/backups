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
