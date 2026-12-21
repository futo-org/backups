import { CronTime } from 'cron';
import { IANAZone } from 'luxon';
import { BackupStatus } from 'src/schema/enum.js';
import { BackupSchedule } from 'src/schema/tables/repositorySchedule.table.js';

const MS_PER_HOUR = 3_600_000;
export const RUNNING_BACKUP_PATIENCE_MS = 72 * MS_PER_HOUR;

export const SUCCESSFUL_BACKUP_STATUSES: ReadonlySet<BackupStatus> = new Set([BackupStatus.Complete]);

const nextRun = ({ cron, timezone }: BackupSchedule, after: Date) =>
  new CronTime(cron, timezone).getNextDateFrom(after, timezone).toJSDate();

export const isValidSchedule = (schedule: BackupSchedule) => {
  if (!IANAZone.isValidZone(schedule.timezone)) {
    return false;
  }

  try {
    nextRun(schedule, new Date());
    return true;
  } catch {
    return false;
  }
};

export const nextRunAfter = (schedules: BackupSchedule[], after: Date): Date | undefined => {
  const runs = schedules.map((schedule) => nextRun(schedule, after).getTime());
  return runs.length === 0 ? undefined : new Date(Math.min(...runs));
};

export interface ScheduledRepository {
  schedules: BackupSchedule[];
  graceSeconds: number;
  overdueGraceHours: number;
  scheduleUpdatedAt: Date;
  lastSuccessfulBackup: Date | null;
  lastStarted: Date | null;
  lastBackup: Date | null;
  lastBackupStatus: BackupStatus | null;
}

export type OverdueCause =
  | { kind: 'silent'; lastSeen: Date | null }
  | { kind: 'running'; startedAt: Date }
  | { kind: 'failing'; failures: number }
  | { kind: 'warning' }
  | { kind: 'cancelled' }
  | { kind: 'skipped'; skips: number };

const latest = (...dates: (Date | null)[]) => new Date(Math.max(...dates.map((date) => date?.getTime() ?? 0)));

export const overdueReference = ({ scheduleUpdatedAt, lastSuccessfulBackup }: ScheduledRepository) =>
  latest(scheduleUpdatedAt, lastSuccessfulBackup);

const isStillRunning = ({ lastBackupStatus, lastStarted }: ScheduledRepository, now: Date) =>
  lastBackupStatus === BackupStatus.Incomplete &&
  lastStarted !== null &&
  now.getTime() - lastStarted.getTime() < RUNNING_BACKUP_PATIENCE_MS;

export const overdueSince = (repository: ScheduledRepository, now: Date): Date | undefined => {
  const reference = overdueReference(repository);
  const expected = nextRunAfter(repository.schedules, reference);
  if (!expected) {
    return;
  }

  const deadline = new Date(
    expected.getTime() + repository.graceSeconds * 1000 + repository.overdueGraceHours * MS_PER_HOUR,
  );
  if (deadline > now || isStillRunning(repository, now)) {
    return;
  }

  return deadline;
};

export const overdueCause = (
  repository: ScheduledRepository,
  attemptsSinceReference: { failed: number; skipped: number },
): OverdueCause => {
  const reference = overdueReference(repository);
  const { lastStarted, lastBackup, lastBackupStatus } = repository;

  if (lastBackupStatus === BackupStatus.Incomplete && lastStarted) {
    return { kind: 'running', startedAt: lastStarted };
  }
  if (lastBackupStatus === BackupStatus.Warn && lastBackup && lastBackup > reference) {
    return { kind: 'warning' };
  }
  if (lastBackupStatus === BackupStatus.Failed && lastBackup && lastBackup > reference) {
    return { kind: 'failing', failures: attemptsSinceReference.failed };
  }
  if (lastBackupStatus === BackupStatus.Cancelled && lastBackup && lastBackup > reference) {
    return { kind: 'cancelled' };
  }
  if (attemptsSinceReference.skipped > 0) {
    return { kind: 'skipped', skips: attemptsSinceReference.skipped };
  }

  const lastSeen = lastStarted || lastBackup ? latest(lastStarted, lastBackup) : null;
  return { kind: 'silent', lastSeen };
};

export const normalizeSchedules = (schedules: BackupSchedule[]) =>
  [...new Map(schedules.map(({ cron, timezone }) => [`${timezone} ${cron}`, { cron, timezone }])).entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([, schedule]) => schedule);
