import { BackupStatus } from 'src/schema/enum.js';
import {
  isValidSchedule,
  nextRunAfter,
  normalizeSchedules,
  overdueCause,
  overdueSince,
  ScheduledRepository,
  SUCCESSFUL_BACKUP_STATUSES,
} from 'src/utils/backupSchedule.js';

const daily = { cron: '0 12 * * *', timezone: 'Europe/Paris' };

const repository = (overrides: Partial<ScheduledRepository> = {}): ScheduledRepository => ({
  schedules: [daily],
  graceSeconds: 0,
  overdueGraceHours: 24,
  scheduleUpdatedAt: new Date('2026-12-01T00:00:00Z'),
  lastSuccessfulBackup: new Date('2026-12-10T11:30:00Z'),
  lastStarted: new Date('2026-12-10T11:00:00Z'),
  lastBackup: new Date('2026-12-10T11:30:00Z'),
  lastBackupStatus: BackupStatus.Complete,
  ...overrides,
});

describe('isValidSchedule', () => {
  it('accepts a cron expression in an IANA time zone', () => {
    expect(isValidSchedule(daily)).toBe(true);
    expect(isValidSchedule({ cron: '0 0 3 * * 0', timezone: 'UTC' })).toBe(true);
  });

  it('rejects an unknown time zone', () => {
    expect(isValidSchedule({ cron: '0 12 * * *', timezone: 'Mars/Olympus' })).toBe(false);
  });

  it('rejects a malformed expression', () => {
    expect(isValidSchedule({ cron: 'every day', timezone: 'UTC' })).toBe(false);
  });

  it('rejects an expression that never fires', () => {
    expect(isValidSchedule({ cron: '0 0 30 2 *', timezone: 'UTC' })).toBe(false);
  });
});

describe('nextRunAfter', () => {
  it('evaluates the expression in its time zone', () => {
    expect(nextRunAfter([daily], new Date('2026-12-16T10:30:00Z'))).toEqual(new Date('2026-12-16T11:00:00Z'));
  });

  it('picks the earliest run across schedules', () => {
    const weekly = { cron: '0 3 * * 0', timezone: 'America/New_York' };
    expect(nextRunAfter([weekly, daily], new Date('2026-12-16T11:30:00Z'))).toEqual(new Date('2026-12-17T11:00:00Z'));
  });

  it('has no run without schedules', () => {
    expect(nextRunAfter([], new Date())).toBeUndefined();
  });
});

describe('overdueSince', () => {
  it('waits for the grace after the first run following the last success', () => {
    const backup = repository();
    expect(overdueSince(backup, new Date('2026-12-12T10:59:00Z'))).toBeUndefined();
    expect(overdueSince(backup, new Date('2026-12-12T11:00:00Z'))).toEqual(new Date('2026-12-12T11:00:00Z'));
  });

  it('adds the grace the client reported', () => {
    const backup = repository({ graceSeconds: 2 * 86_400 });
    expect(overdueSince(backup, new Date('2026-12-14T10:59:00Z'))).toBeUndefined();
    expect(overdueSince(backup, new Date('2026-12-14T11:00:00Z'))).toEqual(new Date('2026-12-14T11:00:00Z'));
  });

  it('counts from the schedule change when it is newer than the last success', () => {
    const backup = repository({ scheduleUpdatedAt: new Date('2026-12-14T00:00:00Z') });
    expect(overdueSince(backup, new Date('2026-12-15T10:59:00Z'))).toBeUndefined();
    expect(overdueSince(backup, new Date('2026-12-15T11:00:00Z'))).toEqual(new Date('2026-12-15T11:00:00Z'));
  });

  it('is not moved by failures, skips or cancellations', () => {
    const backup = repository({ lastBackup: new Date('2026-12-11T11:30:00Z'), lastBackupStatus: BackupStatus.Failed });
    expect(overdueSince(backup, new Date('2026-12-12T12:00:00Z'))).toEqual(new Date('2026-12-12T11:00:00Z'));
  });

  it('gives a running backup three days to finish', () => {
    const backup = repository({
      lastStarted: new Date('2026-12-10T12:00:00Z'),
      lastBackupStatus: BackupStatus.Incomplete,
    });
    expect(overdueSince(backup, new Date('2026-12-13T11:59:00Z'))).toBeUndefined();
    expect(overdueSince(backup, new Date('2026-12-13T12:00:00Z'))).toEqual(new Date('2026-12-12T11:00:00Z'));
  });

  it('keeps waiting for a running backup after the schedule changes', () => {
    const backup = repository({
      lastStarted: new Date('2026-12-10T12:00:00Z'),
      lastBackupStatus: BackupStatus.Incomplete,
      scheduleUpdatedAt: new Date('2026-12-10T18:00:00Z'),
    });
    expect(overdueSince(backup, new Date('2026-12-13T11:59:00Z'))).toBeUndefined();
    expect(overdueSince(backup, new Date('2026-12-13T12:00:00Z'))).toEqual(new Date('2026-12-12T11:00:00Z'));
  });

  it('never fires without schedules', () => {
    expect(overdueSince(repository({ schedules: [] }), new Date('2027-01-01T00:00:00Z'))).toBeUndefined();
  });
});

describe('overdueCause', () => {
  const none = { failed: 0, skipped: 0 };

  it('reports a backup that never finished', () => {
    const startedAt = new Date('2026-12-11T11:00:00Z');
    expect(
      overdueCause(repository({ lastStarted: startedAt, lastBackupStatus: BackupStatus.Incomplete }), none),
    ).toEqual({ kind: 'running', startedAt });
  });

  it('reports a backup that started before the schedule changed as running', () => {
    const startedAt = new Date('2026-12-10T12:00:00Z');
    const backup = repository({
      lastStarted: startedAt,
      lastBackupStatus: BackupStatus.Incomplete,
      scheduleUpdatedAt: new Date('2026-12-10T18:00:00Z'),
    });
    expect(overdueCause(backup, none)).toEqual({ kind: 'running', startedAt });
  });

  it('reports failures since the last success', () => {
    const backup = repository({ lastBackup: new Date('2026-12-11T11:30:00Z'), lastBackupStatus: BackupStatus.Failed });
    expect(overdueCause(backup, { failed: 3, skipped: 1 })).toEqual({ kind: 'failing', failures: 3 });
  });

  it('reports a cancelled backup', () => {
    const backup = repository({
      lastBackup: new Date('2026-12-11T11:30:00Z'),
      lastBackupStatus: BackupStatus.Cancelled,
    });
    expect(overdueCause(backup, none)).toEqual({ kind: 'cancelled' });
  });

  it('reports skipped runs', () => {
    expect(overdueCause(repository(), { failed: 0, skipped: 4 })).toEqual({ kind: 'skipped', skips: 4 });
  });

  it('reports silence with when the client was last heard from', () => {
    expect(overdueCause(repository(), none)).toEqual({ kind: 'silent', lastSeen: new Date('2026-12-10T11:30:00Z') });
    expect(overdueCause(repository({ lastSuccessfulBackup: null, lastStarted: null, lastBackup: null }), none)).toEqual(
      { kind: 'silent', lastSeen: null },
    );
  });
});

describe('normalizeSchedules', () => {
  it('sorts and deduplicates', () => {
    const utc = { cron: '0 * * * *', timezone: 'UTC' };
    expect(normalizeSchedules([utc, daily, { ...utc }])).toEqual([daily, utc]);
  });
});

it('only advances the last complete time for unqualified success', () => {
  expect([...SUCCESSFUL_BACKUP_STATUSES]).toEqual([BackupStatus.Complete]);
});
