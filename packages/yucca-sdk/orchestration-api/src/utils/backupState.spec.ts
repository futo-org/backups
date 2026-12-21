import type { JobDto, JobProgressDto } from '../dto/job.dto.js';
import { JobName, JobStatus } from '../enum.js';
import { deriveBackupState } from './backupState.js';

const backupJob = (id: string, status: JobStatus, times: Partial<JobDto> = {}): JobDto => ({
  id,
  name: JobName.RepositoryBackup,
  repositoryId: 'repository-1',
  status,
  queuedAt: '2026-12-01T10:00:00.000Z',
  ...times,
});

const progress: JobProgressDto = {
  percentDone: 0.43,
  scanning: false,
  bytesDone: 430_000_000,
  totalBytes: 1_000_000_000,
  bytesPerSecond: 120_000_000,
  estimatedEndAt: '2026-12-03T12:05:00.000Z',
  currentFiles: ['/photos/a.jpg'],
};

const noMetrics = { sizeBytes: 0 };

describe(deriveBackupState.name, () => {
  it('reports a first-ever backup as running, with progress and no previous result', () => {
    const running = backupJob('job-1', JobStatus.Running, { start: '2026-12-03T12:00:00.000Z', progress });

    expect(deriveBackupState({ active: running }, noMetrics)).toEqual({
      state: 'running',
      jobId: 'job-1',
      since: '2026-12-03T12:00:00.000Z',
      progress,
      last: undefined,
    });
  });

  it('reports a running backup instead of the last finished one, and keeps that result alongside', () => {
    const failed = backupJob('job-1', JobStatus.Failed, {
      start: '2026-12-02T12:00:00.000Z',
      end: '2026-12-02T12:01:00.000Z',
    });
    const running = backupJob('job-2', JobStatus.Running, { start: '2026-12-03T12:00:00.000Z', progress });

    expect(
      deriveBackupState(
        { active: running, lastFinished: failed },
        { sizeBytes: 0, lastBackup: '2026-12-02T12:00:59.000Z', lastBackupStatus: 'failed' },
      ),
    ).toMatchObject({
      state: 'running',
      jobId: 'job-2',
      progress,
      last: { jobId: 'job-1', status: 'failed', at: '2026-12-02T12:01:00.000Z', duration: 60_000 },
    });
  });

  it('reports a queued backup as queued since it was queued, not as never backed up', () => {
    const queued = backupJob('job-1', JobStatus.Queued, { queuedAt: '2026-12-03T12:00:00.000Z' });

    expect(deriveBackupState({ active: queued }, noMetrics)).toEqual({
      state: 'queued',
      jobId: 'job-1',
      since: '2026-12-03T12:00:00.000Z',
      last: undefined,
    });
  });

  it('reports an interrupted backup even though the metrics still hold an older success', () => {
    const interrupted = backupJob('job-2', JobStatus.Incomplete, {
      start: '2026-12-03T12:00:00.000Z',
      end: '2026-12-03T12:30:00.000Z',
    });

    expect(
      deriveBackupState(
        { lastFinished: interrupted },
        { sizeBytes: 0, lastBackup: '2026-12-02T12:00:00.000Z', lastBackupStatus: 'complete' },
      ),
    ).toEqual({
      state: 'incomplete',
      lastSuccessfulBackup: '2026-12-02T12:00:00.000Z',
      last: { jobId: 'job-2', status: 'incomplete', at: '2026-12-03T12:30:00.000Z', duration: 30 * 60_000 },
    });
  });

  it('reports a success that follows a failure as successful', () => {
    const succeeded = backupJob('job-2', JobStatus.Complete, {
      start: '2026-12-03T12:00:00.000Z',
      end: '2026-12-03T12:10:00.000Z',
    });

    expect(
      deriveBackupState(
        { lastFinished: succeeded },
        { sizeBytes: 0, lastBackup: '2026-12-03T12:09:59.000Z', lastBackupStatus: 'complete' },
      ),
    ).toMatchObject({ state: 'complete', last: { jobId: 'job-2', status: 'complete' } });
  });

  it('reports never backed up when there is no job and no recorded backup', () => {
    expect(deriveBackupState({}, noMetrics)).toEqual({ state: 'never', last: undefined });
  });

  it('falls back to the recorded metrics when the job history is gone', () => {
    expect(
      deriveBackupState(
        {},
        { sizeBytes: 0, lastBackup: '2026-12-02T12:00:00.000Z', lastBackupStatus: 'warn', lastBackupDuration: 5000 },
      ),
    ).toEqual({ state: 'warn', last: { status: 'warn', at: '2026-12-02T12:00:00.000Z', duration: 5000 } });
  });

  it('prefers metrics recorded after the newest remaining job', () => {
    const old = backupJob('job-1', JobStatus.Failed, {
      start: '2026-11-01T12:00:00.000Z',
      end: '2026-11-01T12:01:00.000Z',
    });

    expect(
      deriveBackupState({ lastFinished: old }, { sizeBytes: 0, lastBackup: '2026-12-02T12:00:00.000Z' }),
    ).toMatchObject({ state: 'complete', last: { status: 'complete', at: '2026-12-02T12:00:00.000Z' } });
  });

  it('ignores a backup that was cancelled before it ever started', () => {
    const cancelled = backupJob('job-2', JobStatus.Cancelled, { end: '2026-12-03T12:00:00.000Z' });

    expect(
      deriveBackupState(
        { lastFinished: cancelled },
        { sizeBytes: 0, lastBackup: '2026-12-02T12:00:00.000Z', lastBackupStatus: 'complete' },
      ),
    ).toMatchObject({ state: 'complete', last: { status: 'complete', at: '2026-12-02T12:00:00.000Z' } });
  });
});

it('keeps a recorded success through a partial attempt and an active retry', () => {
  const lastSuccessfulBackup = '2026-12-01T10:00:00.000Z';
  const lastFinished = backupJob('warning', JobStatus.Warn, {
    start: '2026-12-02T10:00:00.000Z',
    end: '2026-12-02T10:05:00.000Z',
  });
  const active = backupJob('retry', JobStatus.Running);
  expect(deriveBackupState({ lastSuccessfulBackup, lastFinished, active }, { sizeBytes: 0 })).toMatchObject({
    state: 'running',
    last: { status: 'warn' },
    lastSuccessfulBackup,
  });
  expect(deriveBackupState({ lastFinished }, { sizeBytes: 0 }).lastSuccessfulBackup).toBeUndefined();
});
