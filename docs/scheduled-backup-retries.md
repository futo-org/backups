# What happens after a scheduled upload loses its connection

Restic first uses its own backend retries. After the process exits, Windows and Linux use the existing desktop retry schedule, including for a failure after reading files. macOS uses the same delays. Standalone keeps its existing startup recovery for interrupted jobs and separately retries a failed upload from an active schedule. Failure details may contain a failed pack or index write followed by a generic cancellation. A deliberate stop takes precedence.

The delays are 2, 5, 10, 15 and 20 minutes after consecutive failures. The desktop apps keep the pending retry in settings and show its time as the next run. A normal schedule slot supersedes the retry. Standalone records the retry time in the failed job, reconstructs timers on startup and checks the originating schedule and latest job before queueing. A newer attempt supersedes the timer. Failure history remains visible after a retry.

Manual backups, user cancellation, unreadable files, authentication failures and quota errors do not start the upload retry sequence. Paused or removed schedules do not run. Each retry starts an ordinary backup. Reuse of earlier work depends on the installed restic version, a valid journal and matching source metadata. A missing journal means restic reads the source again.

## Testing loss of connectivity

Use an isolated REST repository behind the app proxy. Limit uploads so the initial backup of several directories lasts longer than the journal interval. Stop the test storage service after a checkpoint and wait until restic exhausts its backend retry budget. Confirm that the failed job reports the next attempt. Restart storage and check the next backup, the lock list and a restore into a new directory against the input. Repeat after adding files, moving the local cache aside before the second attempt. Both restored trees must match. The warm retry should report resumed files and the fresh-cache run should finish without relying on them.
