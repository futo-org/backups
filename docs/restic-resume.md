# What restic reuses when a backup is interrupted

What a restic backup leaves in the repository when it is interrupted by a container restart, a crash or a cancel,
and what the next run gets out of it. The standalone orchestrator's resume behaviour
(`packages/yucca-sdk/orchestration-api`, `ScheduleService.resumeInterruptedBackups`) is built on this. Check it again
whenever the pinned restic in `packages/standalone-app/Dockerfile` moves.

Sourced from futo-org/restic `520db2d` (0.19.1 + `--walk-concurrency` + scoped excludes; the fork changes nothing
here) and reproduced with that binary, December 2026.

## What survives

restic uploads data as it goes: blobs are packed into pack files and each pack is uploaded once it is full. Which
blob lives in which pack is recorded in **index** files, and restic only writes a partial index when the in-memory
one is "full" (`internal/repository/index/index.go`, `Full`):

- every **10 minutes** (`indexMaxAge`), or
- every **50,000 blobs** (`indexMaxBlobs`),

whichever comes first. The check runs after each pack upload (`MasterIndex.StorePack` → `saveFullIndex`). The final
flush of packs and index (`Repository.flush`) and the snapshot are only written when the backup succeeds.

So after an interruption:

| What | State |
|---|---|
| Snapshot | **none**. No partial or checkpoint snapshot exists, upstream or in the fork. |
| Packs covered by a saved index | Kept, and **known to the next run**, which deduplicates against them |
| Packs uploaded after the last index save | Orphaned: invisible to the next run (re-uploaded), deleted by the next `prune` |
| Lock file | Stale. The orchestrator removes it with `unlock --remove-all` before every backup, and a restore clears it with a plain `unlock` once restic considers it stale |

SIGINT and SIGTERM behave exactly like SIGKILL: on cancel, restic skips the flush and writes nothing extra.

## What the next run costs

- **Upload**: everything the saved index covers is skipped. At most ~10 minutes of uploads (plus packs in flight)
  are lost per interruption.
- **Read**: without a parent snapshot, restic **reads and hashes every file again**, because chunking the content
  is the only way it can learn the blob IDs to look up. The parent snapshot is what lets restic skip unchanged files
  by metadata. An interrupted *first* backup has none. An interrupted *incremental* backup still has the previous
  completed snapshot, so only new or changed files are re-read.
- **Prune in between destroys the progress.** The data the interrupted run uploaded is referenced by no snapshot, so
  any `prune` (or `forget --prune`) that runs before the resume deletes all of it.

## Reproduction

120,000 files of 4 KiB random data (469 MiB), local repository, `restic backup --json`, killed once ~90,000 files were
processed:

| | SIGKILL / SIGINT / SIGTERM | SIGKILL, then `prune`, then resume |
|---|---|---|
| Snapshots after the interruption | 0 | 0 |
| Index files / packs after the interruption | 1 / 22 (356 MiB) | 1 / 22 |
| Blobs the saved index covered | 52,715 | deleted by prune (353 MiB) |
| Resume: files read | 120,000 (all) | 120,000 |
| Resume: new data blobs | 67,285 (52,715 reused) | 120,000 (nothing reused) |
| Orphaned packs left for prune | 145 MiB | – |

## Approach chosen

**Resume promptly and rely on restic's own deduplication.** Never write extra snapshots.

A backup stopped by a graceful shutdown (`docker stop`, Nest shutdown hooks) is persisted as `incomplete`, like one
cut off by a crash or a lost leadership; only an explicit user cancel stays `cancelled`. On startup, and whenever an
instance takes over leadership, every repository whose latest backup is `incomplete` gets a backup re-queued after a
delay. The delay starts at 1 minute and doubles for each consecutive interrupted run that
lasted under 10 minutes (one that saved no index, which points at a crash loop rather than a restart). It is capped at
1 hour. The resumed job is flagged (`JobDto.resumed`), notes `Resumed after interruption` in its log, and shows it in
the UI. Nothing is resumed if another backup was queued meanwhile, if the repository is gone or restore-only, or if every
schedule containing it is paused.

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

Dedup saves the upload, not the read. A resumed first backup re-reads everything already uploaded before it reaches
new data. For each window between restarts, progress ≈ upload rate × (window − uploaded bytes ÷ read rate). At
~300 MB/s of read throughput a day of reading covers ~26 TB. A first backup much larger than that still never
converges under **daily** restarts: it stops gaining ground once re-reading the uploaded data fills the window. Fixing
that needs a parent for the resume, either restic-level checkpointing in the fork (with the visibility and WORM
problems above solved) or keeping the container up until the first backup completes.
