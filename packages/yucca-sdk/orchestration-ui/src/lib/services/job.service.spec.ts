import { SocketEvent } from '$lib/events';
import type {
  JobDto,
  JobProgressDto,
  YuccaJobName,
  YuccaJobStatus,
} from '$lib/fetch-client';
import {
  describeProgress,
  getJobProgress,
  getRemainingText,
  useBackupJobMonitor,
} from '$lib/services/job.service';
import { toastManager } from '@immich/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib', () => ({ sdk: {} }));

vi.mock('@immich/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@immich/ui')>()),
  toastManager: { show: vi.fn() },
}));

const createJob = (id: string, name: YuccaJobName) =>
  new SocketEvent('JobCreate', {
    job: { id, name, repositoryId: 'repository-1' } as JobDto,
  });

const updateJob = (jobId: string, status: YuccaJobStatus) =>
  new SocketEvent('JobUpdate', {
    jobId,
    repositoryId: 'repository-1',
    job: { status },
  });

describe('useBackupJobMonitor', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['complete', 'success', 'Backup complete'],
    ['warn', 'warning', 'Backup completed with warnings'],
    ['failed', 'danger', 'Backup failed'],
    ['cancelled', 'secondary', 'Backup cancelled'],
    ['incomplete', 'warning', 'Backup interrupted'],
  ] as const)('shows a %s backup as a %s alert', (status, color, title) => {
    const monitor = useBackupJobMonitor();

    monitor.onJobCreate(createJob('job-1', 'repository-backup'));
    monitor.onJobUpdate(updateJob('job-1', status));

    expect(toastManager.show).toHaveBeenCalledWith(
      expect.objectContaining({ color, title }),
      { closable: true },
    );
  });

  it('alerts once per backup, after it stops running', () => {
    const monitor = useBackupJobMonitor();

    monitor.onJobCreate(createJob('job-1', 'repository-backup'));
    monitor.onJobUpdate(updateJob('job-1', 'running'));
    expect(toastManager.show).not.toHaveBeenCalled();

    monitor.onJobUpdate(updateJob('job-1', 'complete'));
    monitor.onJobUpdate(updateJob('job-1', 'complete'));
    expect(toastManager.show).toHaveBeenCalledTimes(1);
  });

  it('ignores other jobs and jobs it did not see queued', () => {
    const monitor = useBackupJobMonitor();

    monitor.onJobCreate(createJob('job-1', 'repository-restore'));
    monitor.onJobCreate(createJob('job-2', 'repository-prune'));
    monitor.onJobUpdate(updateJob('job-1', 'complete'));
    monitor.onJobUpdate(updateJob('job-2', 'complete'));
    monitor.onJobUpdate(updateJob('job-3', 'complete'));

    expect(toastManager.show).not.toHaveBeenCalled();
  });
});

const now = Date.parse('2026-01-01T12:00:00Z');

const progress = (overrides: Partial<JobProgressDto> = {}): JobProgressDto => ({
  percentDone: 0.5,
  scanning: false,
  bytesDone: 50,
  totalBytes: 100,
  currentFiles: [],
  ...overrides,
});

const endingIn = (milliseconds: number) =>
  new Date(now + milliseconds).toISOString();

const job = (overrides: Partial<JobDto>) =>
  ({ id: 'job-1', status: 'running', ...overrides }) as JobDto;

describe('getJobProgress', () => {
  it('reports the progress of a running job', () => {
    expect(
      getJobProgress(
        job({
          progress: { percentDone: 0.25, scanning: false, currentFiles: [] },
        }),
      ),
    ).toBe(0.25);
  });

  it('reports a job that finished successfully as fully done without progress', () => {
    expect(getJobProgress(job({ status: 'complete' }))).toBe(1);
    expect(getJobProgress(job({ status: 'warn' }))).toBe(1);
  });

  it('reports nothing done before the job loads', () => {
    expect(getJobProgress(undefined)).toBe(0);
  });
});

describe('getRemainingText', () => {
  it('says nothing without progress', () => {
    expect(getRemainingText(undefined, now)).toBe('');
  });

  it('says files are being scanned before restic has counted them', () => {
    expect(
      getRemainingText(
        progress({ scanning: true, estimatedEndAt: endingIn(600_000) }),
        now,
      ),
    ).toBe('Scanning files…');
  });

  it('says the time is being calculated before the first estimate', () => {
    expect(getRemainingText(progress(), now)).toBe(
      'Calculating time remaining…',
    );
  });

  it('says nearly done once every byte is uploaded', () => {
    expect(
      getRemainingText(progress({ bytesDone: 100, percentDone: 1 }), now),
    ).toBe('Nearly done.');
  });

  it('says nearly done once the estimated end has passed', () => {
    expect(
      getRemainingText(progress({ estimatedEndAt: endingIn(-5000) }), now),
    ).toBe('Nearly done.');
  });

  it('says less than a minute in the final minute', () => {
    expect(
      getRemainingText(progress({ estimatedEndAt: endingIn(45_000) }), now),
    ).toBe('Less than a minute remaining');
  });

  it('rounds the time left to the nearest minute', () => {
    expect(
      getRemainingText(
        progress({ estimatedEndAt: endingIn(150_000 + 29_000) }),
        now,
      ),
    ).toBe('About 3m remaining');
  });

  it('spells months with a capital M and keeps at most three units', () => {
    const day = 86_400_000;
    expect(
      getRemainingText(
        progress({
          estimatedEndAt: endingIn(
            (4 * 30 + 1) * day + 21 * 3_600_000 + 9 * 60_000,
          ),
        }),
        now,
      ),
    ).toBe('About 4M, 1d, 21h remaining');
  });
});

describe('describeProgress', () => {
  const MiB = 1024 * 1024;
  const uploading = progress({
    percentDone: 0.43,
    bytesDone: 430 * MiB,
    totalBytes: 1000 * MiB,
    bytesPerSecond: 15_000_000,
    estimatedEndAt: endingIn(5 * 60_000),
  });

  it('describes an upload with its size, speed and time left', () => {
    expect(describeProgress(uploading, now)).toEqual([
      '43%',
      '430 MiB of 1,000 MiB',
      '120 Mbps',
      'About 5m remaining',
    ]);
  });

  it('leaves out the percentage and speed when compact', () => {
    expect(describeProgress(uploading, now, true)).toEqual([
      '430 MiB of 1,000 MiB',
      'About 5m remaining',
    ]);
  });

  it('says files are being scanned before the upload starts', () => {
    expect(describeProgress(progress({ scanning: true }), now)).toEqual([
      'Scanning files…',
    ]);
  });

  it('says the backup is preparing before any progress arrives', () => {
    expect(describeProgress(undefined, now)).toEqual(['Preparing…']);
  });
});
