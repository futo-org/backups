# What restic reuses when a backup is interrupted

What a restic backup leaves in the repository and in its cache when it is interrupted by a container restart, a crash
or a cancel, and what the next run gets out of it. The standalone orchestrator's resume behaviour
(`packages/yucca-sdk/orchestration-api`, `ScheduleService.resumeInterruptedBackups`) is built on this. Check it again
whenever the pinned restic in `packages/standalone-app/Dockerfile` moves.

Sourced from futo-org/restic `6cbe43fde` (0.20.0+futo.5: 0.20.0 + `--walk-concurrency` + scoped excludes + the resume
journal + `--graceful-stop`; branch `feat/graceful-stop`, futo-org/restic#2), December 2026. The futo.5 table below was
measured with the earlier build `b8154159c`, which had no `--stop-timeout`; on a fast repository both stop the same way.

## What survives

restic uploads data as it goes: blobs are packed into pack files and each pack is uploaded once it is full. Which
blob lives in which pack is recorded in **index** files, and restic only writes a partial index when the in-memory
one is "full" (`internal/repository/index/index.go`, `Full`):

- every **10 minutes** (`indexMaxAge`), or
- every **50,000 blobs** (`indexMaxBlobs`),

whichever comes first. The check runs after each pack upload (`MasterIndex.StorePack` → `saveFullIndex`). Without a
graceful stop, the final flush of packs and index (`Repository.flush`) and the snapshot are only written when the
backup succeeds.

Every backup also keeps a **resume journal** in its cache, `<cache>/<repository id>/resume/<key>`, encrypted with the
repository key (`internal/archiver/resume_journal.go`). The key is a hash of what `--group-by` selects among host,
paths and tags, so the journal is found under the same conditions as a parent snapshot; the orchestrator backs up with
`--group-by paths`. The journal records the tree of each directory once it is finished, and every **10 minutes**
(`Options.ResumeInterval`, `Archiver.startResumeTick`) a tick flushes the tree packs and the index and records the
files finished so far in directories that are still being read. A record only counts if the next run's index covers
it. The journal is removed once a snapshot is saved, swept after 30 days without use (`resumeJournalMaxAge`), and not
used with `--dry-run`, `--force`, `--stdin`, `--stdin-from-command` or `--no-cache`.

So after an interruption:

| What | After a kill (SIGKILL, or SIGINT/SIGTERM without `--graceful-stop`) | After a graceful stop |
|---|---|---|
| Snapshot | **none**. No partial or checkpoint snapshot exists, upstream or in the fork | **none**, exit code 130, `backup stopped before completion`. A stop that comes after the root tree was saved is ignored if the remaining uploads finish in time: the snapshot is created and restic exits 0 |
| Packs covered by a saved index | Kept, and **known to the next run**, which deduplicates against them | Kept and known to the next run |
| Packs uploaded after the last index save | Orphaned: invisible to the next run (re-uploaded), deleted by the next `prune` | Indexed. Packs still uploading after a third of `--stop-timeout` are dropped |
| Finished files | Those the journal recorded and a saved index covers; the 10-minute tick saves both. Files finished after the last tick may be read again | Those whose data reached the repository. Files in dropped packs are read again |
| Lock file | Stale after SIGKILL; the orchestrator removes it with `unlock --remove-all` before every backup. SIGINT and SIGTERM remove it | Released, unless the backend cannot be reached |

Without `--graceful-stop`, SIGINT and SIGTERM keep no more than SIGKILL does: restic skips the flush and only removes
its lock. With it, the first SIGINT or SIGTERM (or, with `--stop-on-stdin-close`, stdin reaching EOF) stops the
backup: restic reads no new files, saves the index and the journal and releases its lock (`cmd/restic/cleanup.go`,
`internal/archiver/stop.go`). `--stop-timeout` (15 seconds by default) bounds all of it: uploads get the first third,
then every pack that is not stored yet is dropped (`Repository.AbandonUploads`); at five sixths all retries end, and
restic exits with 130 when the time is up, even if the backend does not answer. 0 waits for every upload. A second
signal cancels at once; after a stop through stdin it takes two signals. A failure during the stop wins over the stop,
and restic exits as for any other failure. Neither flag is accepted with `--stdin` or `--stdin-from-command`, and
`--stop-on-stdin-close` also needs stdin to be a pipe or socket that stays open, and is refused with `--files-from -`
and with a password read from stdin.

## What the next run costs

- **Upload**: everything the saved index covers is skipped. A kill loses at most ~10 minutes of uploads (plus packs in
  flight) per interruption; a graceful stop loses only the packs it dropped. With many connections sharing a slow
  uplink, all packs finish at about the same time, so a stop in the first minutes may keep nothing.
- **Read**: a run with the same group key and cache uses the journal like a parent snapshot: a file whose size, mtime,
  ctime and inode are unchanged and whose data is all in the index is not read again (`reuseResumedFile`; the JSON
  `status` and `summary` messages count these as `files_resumed` and `bytes_resumed`). Files the interrupted run had
  not finished are read again. Without the journal, an interrupted *first* backup still **reads and hashes every file
  again**: chunking the content is the only way restic can learn the blob IDs to look up, unless a parent snapshot or
  the journal lets it skip a file by its metadata. An interrupted *incremental* backup still has the previous
  completed snapshot, so only new or changed files are re-read.
- **Prune in between destroys the progress.** The data the interrupted run uploaded is referenced by no snapshot, so
  any `prune` (or `forget --prune`) that runs before the resume deletes all of it; the journal's records then fail the
  index check and those files are read again.

## Reproduction

120,000 files of 4 KiB random data (469 MiB) in one directory, local repository, `restic backup --json`, interrupted
once ~90,000 files were processed, then `unlock --remove-all` and the same backup again with the same cache.

### 0.20.0+futo.5

| | SIGKILL | SIGKILL after the first tick | SIGINT or SIGTERM | `--graceful-stop`, SIGTERM | `--graceful-stop`, SIGTERM, then `prune` |
|---|---|---|---|---|---|
| Exit code | – (killed) | – (killed) | 130 (`unable to save snapshot: context canceled`) | 130 (`backup stopped before completion`) | 130 |
| Snapshots after the interruption | 0 | 0 | 0 | 0 | 0 |
| Index files / packs after the interruption | 1 / 22 (356 MiB) | 2 / 20 (323 MiB) | 1 / 22 (356 MiB) | 2 / 23 (364 MiB) | 2 / 23 (361 MiB), 0 / 0 after the prune |
| Data blobs a saved index covered | 52,715 | 64,880 | 52,715 | 91,408 (every finished file) | 90,672, deleted by prune |
| Orphaned packs | 9 (145 MiB) | 4 (65 MiB) | 9 (145 MiB) | 0 | – |
| Locks left | 1 | 1 | 0 | 0 | 0 |
| Resume: files reused from the journal | 0 | 64,880 | 0 | 91,408 | 0 |
| Resume: files read | 120,000 (all) | 55,120 | 120,000 (all) | 28,592 | 120,000 (all) |
| Resume: new data blobs | 67,285 (52,715 reused) | 55,120 | 67,285 (52,715 reused) | 28,592 | 120,000 (nothing reused) |

Files read is 120,000 minus the resumed run's `files_resumed`. The other runs end within seconds, before the first
tick, so a kill leaves an empty journal and costs exactly what it did before the journal. The "after the first tick"
run was slowed down with `--limit-upload 450` and killed at 680 seconds, 80 seconds after the tick, with 89,048 files
processed: the index saved by the tick covered 64,880 files, and the next run reused every one of them.

### 0.19.1+futo.3, before the journal

| | SIGKILL / SIGINT / SIGTERM | SIGKILL, then `prune`, then resume |
|---|---|---|
| Snapshots after the interruption | 0 | 0 |
| Index files / packs after the interruption | 1 / 22 (356 MiB) | 1 / 22 |
| Blobs the saved index covered | 52,715 | deleted by prune (353 MiB) |
| Resume: files read | 120,000 (all) | 120,000 |
| Resume: new data blobs | 67,285 (52,715 reused) | 120,000 (nothing reused) |
| Orphaned packs left for prune | 145 MiB | – |

## Approach chosen

**Resume promptly; restic's resume journal and deduplication do the rest.** Never write extra snapshots.

When its restic supports them (restic-wrapper `features().gracefulStop`: futo revision 5 or later), the
orchestrator backs up with `--graceful-stop --stop-on-stdin-close` and stops a backup by closing restic's stdin. restic
gets 60 seconds to save its progress after a user cancel and 20 seconds on shutdown before it is killed. A lost
leadership kills restic at once, because the new leader may run `unlock --remove-all` and `prune` on the same
repository straight away. The standalone docs ask for a 60-second container stop timeout: those 20 seconds, up to 30
more to finish shipping support-mode logs, and a margin. With Docker's default of 10 seconds, a stop with much data
still in flight is cut short and becomes a kill.

A backup stopped by a graceful shutdown (`docker stop`, Nest shutdown hooks) is persisted as `incomplete`, like one
cut off by a crash, a lost leadership or a signal the orchestrator did not send (restic exit code 130); only an explicit
user cancel stays `cancelled`. On startup, and whenever an instance takes over leadership, every repository whose
latest backup is `incomplete` gets a backup re-queued after a delay. The delay starts at 1 minute and doubles for each
consecutive interrupted run that lasted under 10 minutes (after a kill, one that saved no index, which points at a
crash loop rather than a restart). It is capped at 1 hour. The resumed job is flagged (`JobDto.resumed`), notes
`Resumed after interruption` in its log, and shows it in the UI. Nothing is resumed if another backup was queued
meanwhile, if the repository is gone or restore-only, or if every schedule containing it is paused.

Rejected: **checkpoint snapshots**. restic has no checkpoint mode. Emulating one means the orchestrator backs up
growing subsets (with excludes or path subsets) as interim snapshots, each used as the parent of the next, so a resume
skips re-reading. It was rejected because:

- interim snapshots are real snapshots: every client that lists snapshots (restore points, Immich restore-from-point,
  any restic CLI) shows them, and a user can restore one believing it is a full backup;
- retention runs `forget --group-by paths`, so interim snapshots either count against `--keep-last` or, with
  different paths, form groups of their own that never expire;
- on WORM repositories michael refuses every `DELETE` except locks, so interim snapshots could never be removed;
- staging needs a full metadata walk up front to partition the data.

## Known limit

The journal lives in the restic cache, so it only helps a run with the same cache and the same group key. It does
nothing when `/cache` is not a persistent volume, when another replica with its own `/cache` runs the resume, when the
cache was deleted in between, or, under `--group-by paths`, when the backup's paths changed. It also does nothing for
an Immich server until its image ships 0.20.0+futo.4 or later. Those runs fall back to deduplication alone, which saves
the upload, not the read: a resumed first backup re-reads everything already uploaded before it reaches new data. For
each window between restarts, progress ≈ upload rate × (window − uploaded bytes ÷ read rate). At ~300 MB/s of read
throughput a day of reading covers ~26 TB, so a first backup much larger than that never converges under **daily**
restarts.
