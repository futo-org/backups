import type { ImmichBackupStatusDto } from '$lib/fetch-client';
import { toImmichBackupStatus } from '$lib/services/immich.integration.service';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib', () => ({ sdk: {} }));

const backedUp = {
  repository: {
    metrics: {
      lastBackup: '2026-09-30T12:00:00.000Z',
      lastBackupStatus: 'complete',
    },
  },
  schedule: { paused: false },
} as unknown as ImmichBackupStatusDto;

const paused = (status: ImmichBackupStatusDto) =>
  ({
    ...status,
    schedule: { ...status.schedule, paused: true },
  }) as ImmichBackupStatusDto;

describe('toImmichBackupStatus', () => {
  it('reports the last backup outcome while the schedule runs', () => {
    expect(toImmichBackupStatus(backedUp, false)).toEqual({
      kind: 'complete',
      lastBackup: '2026-09-30T12:00:00.000Z',
    });
  });

  it('reports a signed-out account over an offline backend', () => {
    const signedOut = {
      ...backedUp,
      backend: { isOnline: false, signedOut: true },
    } as ImmichBackupStatusDto;

    expect(toImmichBackupStatus(signedOut, false)).toEqual({
      kind: 'signed-out',
    });
  });

  it('reports a paused schedule even after a backup has run', () => {
    expect(toImmichBackupStatus(paused(backedUp), false)).toEqual({
      kind: 'paused',
    });
  });

  it.each(['failed', 'warn'] as const)(
    'reports a %s last backup over a paused schedule',
    (lastBackupStatus) => {
      const status = paused({
        ...backedUp,
        repository: {
          metrics: { ...backedUp.repository!.metrics, lastBackupStatus },
        },
      } as ImmichBackupStatusDto);

      expect(toImmichBackupStatus(status, false)).toEqual({
        kind: lastBackupStatus,
        lastBackup: '2026-09-30T12:00:00.000Z',
      });
    },
  );

  it.each(['queued', 'running'] as const)(
    'reports a %s backup as running over a paused schedule, with its job to cancel',
    (jobStatus) => {
      const running = {
        ...paused(backedUp),
        latestBackupJob: { id: 'job-1', status: jobStatus },
      } as ImmichBackupStatusDto;

      expect(toImmichBackupStatus(running, false)).toEqual({
        kind: 'running',
        jobId: 'job-1',
        queued: jobStatus === 'queued',
      });
    },
  );

  it('reports a first-ever backup as running with its progress, not as never run', () => {
    const progress = {
      percentDone: 0.43,
      scanning: false,
      bytesPerSecond: 120,
      currentFiles: [],
    };
    const running = {
      repository: {
        metrics: { sizeBytes: 0 },
        backupState: { state: 'running', jobId: 'job-1', progress },
      },
      schedule: { paused: false },
    } as unknown as ImmichBackupStatusDto;

    expect(toImmichBackupStatus(running, false)).toEqual({
      kind: 'running',
      jobId: 'job-1',
      queued: false,
      progress,
    });
  });

  it('follows the backup state over a stale finished job', () => {
    const running = {
      ...backedUp,
      repository: {
        ...backedUp.repository,
        backupState: { state: 'running', jobId: 'job-2' },
      },
      latestBackupJob: { id: 'job-1', status: 'complete' },
    } as ImmichBackupStatusDto;

    expect(toImmichBackupStatus(running, false)).toMatchObject({
      kind: 'running',
      jobId: 'job-2',
    });
  });

  it('reports an interrupted backup even though the metrics still hold an older success', () => {
    const interrupted = {
      ...backedUp,
      repository: {
        ...backedUp.repository,
        backupState: {
          state: 'incomplete',
          last: {
            jobId: 'job-2',
            status: 'incomplete',
            at: '2026-10-01T12:00:00.000Z',
          },
        },
      },
    } as ImmichBackupStatusDto;

    expect(toImmichBackupStatus(interrupted, false)).toEqual({
      kind: 'incomplete',
      lastBackup: '2026-10-01T12:00:00.000Z',
      jobId: 'job-2',
    });
  });

  it('reports the last backup once its job has finished', () => {
    const finished = {
      ...backedUp,
      latestBackupJob: { id: 'job-1', status: 'complete' },
    } as ImmichBackupStatusDto;

    expect(toImmichBackupStatus(finished, false)).toEqual({
      kind: 'complete',
      lastBackup: '2026-09-30T12:00:00.000Z',
    });
  });
});
