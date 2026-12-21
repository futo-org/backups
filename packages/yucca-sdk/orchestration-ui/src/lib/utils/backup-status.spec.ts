import type {
  JobDto,
  JobProgressDto,
  LocalRepositoryDto,
  RepositoryBackupStateDto,
} from '$lib/fetch-client';
import {
  applyBackupJobCreate,
  applyBackupJobTick,
  applyBackupJobUpdate,
  formatTransferred,
  getBackupState,
  getRunningBadgeText,
  shouldRefetchBackupState,
} from '$lib/utils/backup-status';
import { describe, expect, it } from 'vitest';

const MB = 1_000_000;

const progress = (overrides: Partial<JobProgressDto> = {}): JobProgressDto => ({
  percentDone: 0.43,
  scanning: false,
  bytesDone: 430 * MB,
  totalBytes: 1000 * MB,
  bytesPerSecond: 15_000_000,
  currentFiles: [],
  ...overrides,
});

const backupJob = (overrides: Partial<JobDto> = {}) =>
  ({
    id: 'job-2',
    name: 'repository-backup',
    repositoryId: 'repository-1',
    status: 'queued',
    queuedAt: '2026-12-03T12:00:00.000Z',
    ...overrides,
  }) as JobDto;

const failedYesterday: RepositoryBackupStateDto = {
  state: 'failed',
  last: { jobId: 'job-1', status: 'failed', at: '2026-12-02T12:00:00.000Z' },
};

describe('getBackupState', () => {
  it('uses the state derived by the orchestrator', () => {
    const backupState: RepositoryBackupStateDto = {
      state: 'running',
      jobId: 'job-1',
    };

    expect(getBackupState({ metrics: { sizeBytes: 0 }, backupState })).toBe(
      backupState,
    );
  });

  it('falls back to the last recorded backup without one', () => {
    const repository = {
      metrics: {
        sizeBytes: 0,
        lastBackup: '2026-12-02T12:00:00.000Z',
        lastBackupStatus: 'warn',
        lastBackupDuration: 5000,
      },
    } as LocalRepositoryDto;

    expect(getBackupState(repository)).toEqual({
      state: 'warn',
      last: { status: 'warn', at: '2026-12-02T12:00:00.000Z', duration: 5000 },
    });
  });

  it('keeps a legacy timestamp without claiming the attempt succeeded', () => {
    const lastBackup = '2026-12-02T12:00:00.000Z';
    expect(getBackupState({ metrics: { sizeBytes: 0, lastBackup } })).toEqual({
      state: 'unknown',
      last: { status: 'unknown', at: lastBackup },
    });
  });

  it('reports never backed up without a recorded backup', () => {
    expect(getBackupState({ metrics: { sizeBytes: 0 } })).toEqual({
      state: 'never',
      last: undefined,
    });
  });
});

describe('applying backup job events', () => {
  it('follows a first-ever backup from queued to running to complete', () => {
    const never: RepositoryBackupStateDto = { state: 'never' };

    const queued = applyBackupJobCreate(never, backupJob());
    expect(queued).toEqual({
      state: 'queued',
      jobId: 'job-2',
      since: '2026-12-03T12:00:00.000Z',
      last: undefined,
    });

    const running = applyBackupJobUpdate(queued, 'job-2', {
      status: 'running',
      start: '2026-12-03T12:00:01.000Z',
    });
    expect(running).toMatchObject({
      state: 'running',
      since: '2026-12-03T12:00:01.000Z',
    });

    const ticking = applyBackupJobTick(running, 'job-2', progress());
    expect(ticking.progress).toEqual(progress());

    expect(
      applyBackupJobUpdate(ticking, 'job-2', {
        status: 'complete',
        end: '2026-12-03T12:10:01.000Z',
      }),
    ).toEqual({
      state: 'complete',
      lastSuccessfulBackup: '2026-12-03T12:10:01.000Z',
      last: {
        jobId: 'job-2',
        status: 'complete',
        at: '2026-12-03T12:10:01.000Z',
        duration: 600_000,
      },
    });
  });

  it('keeps the previous failure alongside a running backup and replaces it once that succeeds', () => {
    const running = applyBackupJobUpdate(
      applyBackupJobCreate(failedYesterday, backupJob()),
      'job-2',
      { status: 'running', start: '2026-12-03T12:00:00.000Z' },
    );
    expect(running).toMatchObject({
      state: 'running',
      last: failedYesterday.last,
    });

    expect(
      applyBackupJobUpdate(running, 'job-2', {
        status: 'complete',
        end: '2026-12-03T12:01:00.000Z',
      }),
    ).toMatchObject({ state: 'complete', last: { status: 'complete' } });
  });

  it('reports a running backup that was interrupted', () => {
    const running: RepositoryBackupStateDto = {
      state: 'running',
      jobId: 'job-2',
      since: '2026-12-03T12:00:00.000Z',
      progress: progress(),
      last: failedYesterday.last,
    };

    expect(
      applyBackupJobUpdate(running, 'job-2', {
        status: 'incomplete',
        end: '2026-12-03T12:30:00.000Z',
      }),
    ).toEqual({
      state: 'incomplete',
      last: {
        jobId: 'job-2',
        status: 'incomplete',
        at: '2026-12-03T12:30:00.000Z',
        duration: 30 * 60_000,
      },
    });
  });

  it('returns to the previous result when a queued backup is cancelled before it starts', () => {
    const queued = applyBackupJobCreate(failedYesterday, backupJob());

    expect(
      applyBackupJobUpdate(queued, 'job-2', { status: 'cancelled' }),
    ).toEqual(failedYesterday);
  });

  it('keeps following the running backup while another one is queued', () => {
    const running: RepositoryBackupStateDto = {
      state: 'running',
      jobId: 'job-2',
    };

    expect(applyBackupJobCreate(running, backupJob({ id: 'job-3' }))).toBe(
      running,
    );
    expect(applyBackupJobUpdate(running, 'job-3', { status: 'complete' })).toBe(
      running,
    );
    expect(applyBackupJobTick(running, 'job-3', progress())).toBe(running);
  });

  it('picks up a running backup whose queued event was missed', () => {
    expect(
      applyBackupJobUpdate(failedYesterday, 'job-2', {
        name: 'repository-backup',
        status: 'running',
        start: '2026-12-03T12:00:00.000Z',
      }),
    ).toEqual({
      state: 'running',
      jobId: 'job-2',
      since: '2026-12-03T12:00:00.000Z',
      last: failedYesterday.last,
    });
  });

  it('ignores other jobs of the repository starting', () => {
    expect(
      applyBackupJobUpdate(failedYesterday, 'job-2', {
        name: 'repository-prune',
        status: 'running',
      }),
    ).toBe(failedYesterday);
  });

  it('ignores jobs other than backups', () => {
    expect(
      applyBackupJobCreate(
        failedYesterday,
        backupJob({ name: 'repository-prune' }),
      ),
    ).toBe(failedYesterday);
  });
});

describe('getRunningBadgeText', () => {
  it('shows the percentage and the upload speed', () => {
    expect(getRunningBadgeText(progress())).toBe('Running 43% · 120 Mbps');
  });

  it('shows slow uploads in megabits with one decimal', () => {
    expect(getRunningBadgeText(progress({ bytesPerSecond: 312_500 }))).toBe(
      'Running 43% · 2.5 Mbps',
    );
  });

  it('shows only the percentage until the speed is known', () => {
    expect(getRunningBadgeText(progress({ bytesPerSecond: undefined }))).toBe(
      'Running 43%',
    );
  });

  it('says files are being scanned instead of a misleading percentage', () => {
    expect(getRunningBadgeText(progress({ scanning: true }))).toBe(
      'Running · Scanning files',
    );
  });

  it('says running before the first progress arrives', () => {
    expect(getRunningBadgeText(undefined)).toBe('Running');
  });
});

describe('formatTransferred', () => {
  it('shows the bytes uploaded out of the total', () => {
    expect(formatTransferred(progress())).toBe('430 MB of 1 GB');
  });

  it('shows only the bytes uploaded once the total is unknown', () => {
    expect(formatTransferred(progress({ totalBytes: undefined }))).toBe(
      '430 MB',
    );
  });
});

describe('shouldRefetchBackupState', () => {
  const running: RepositoryBackupStateDto = {
    state: 'running',
    jobId: 'job-1',
  };

  it('refetches once the followed backup finishes', () => {
    expect(
      shouldRefetchBackupState(running, 'job-1', { status: 'complete' }),
    ).toBe(true);
    expect(
      shouldRefetchBackupState(running, 'job-1', { status: 'running' }),
    ).toBe(false);
  });

  it('refetches for a backup it was not following', () => {
    expect(
      shouldRefetchBackupState(running, 'job-2', {
        name: 'repository-backup',
        status: 'running',
      }),
    ).toBe(true);
    expect(
      shouldRefetchBackupState({ state: 'never' }, 'job-2', {
        name: 'repository-backup',
        status: 'failed',
      }),
    ).toBe(true);
  });

  it('ignores other jobs and queued backups', () => {
    expect(
      shouldRefetchBackupState(running, 'job-2', {
        name: 'repository-sync-metrics',
        status: 'complete',
      }),
    ).toBe(false);
    expect(
      shouldRefetchBackupState(running, 'job-2', {
        name: 'repository-backup',
        status: 'queued',
      }),
    ).toBe(false);
  });
});

it.each(['failed', 'warn', 'cancelled', 'incomplete'] as const)(
  'keeps the last complete backup through a retry that ends %s',
  (status) => {
    const lastSuccessfulBackup = '2026-12-01T10:00:00.000Z';
    const queued = applyBackupJobCreate(
      { ...failedYesterday, lastSuccessfulBackup },
      backupJob(),
    );
    const running = applyBackupJobUpdate(queued, 'job-2', {
      status: 'running',
    });
    expect(running.lastSuccessfulBackup).toBe(lastSuccessfulBackup);
    expect(
      applyBackupJobUpdate(running, 'job-2', { status }).lastSuccessfulBackup,
    ).toBe(lastSuccessfulBackup);
  },
);
