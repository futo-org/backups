import { ResticBackupCommandCouldNotReadSourceDataError } from '@futo-org/restic-wrapper';
import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigurationKey, JobName, JobStatus } from '../src/enum.js';
import { type GatewayEvent } from '../src/events/events.gateway.js';
import { ConfigRepository } from '../src/repositories/config.repository.js';
import { JobRepository } from '../src/repositories/job.repository.js';
import { ModuleConfigRepository } from '../src/repositories/moduleConfig.repository.js';
import { BootstrapService } from '../src/services/bootstrap.service.js';
import { OnboardingService } from '../src/services/onboarding.service.js';
import { RepositoryService } from '../src/services/repository.service.js';
import { RESTIC_NOT_FOUND_MESSAGE, ResticNotFoundError } from '../src/utils/errors.js';
import { SupportSession } from '../src/utils/supportSession.js';
import { createTestingModule, TestContext, waitForEvent } from './testUtils.js';

let ctx: TestContext;
let repositoryId: string;

const forget = (snapshotId: string) =>
  ({ name: JobName.RepositorySnapshotForget, data: { repositoryId, snapshotId } }) as const;

const getJob = (id: string) =>
  ctx.db.selectFrom('futo_backups_jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

const insertJob = async (status: JobStatus, queuedAt: Date, logFilePath = `logs/jobs/${randomUUID()}.jsonl`) => {
  const { id } = await ctx.db
    .insertInto('futo_backups_jobs')
    .values({
      name: JobName.RepositorySnapshotForget,
      repositoryId,
      data: { repositoryId, snapshotId: 'snapshot-1' },
      status,
      logFilePath,
      queuedAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  return id;
};

const blockForgetUntilAborted = () => {
  const started = Promise.withResolvers<void>();
  ctx.resticMock.forget.mockImplementationOnce(
    (...args: unknown[]) =>
      new Promise((_, reject) => {
        started.resolve();
        const signal = args[5] as AbortSignal;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }) as never,
  );

  return started.promise;
};

beforeAll(async () => {
  ctx = await createTestingModule();

  const { repository } = await ctx.module
    .get(RepositoryService)
    .createRepository({ name: 'Jobs', worm: false, paths: ['/tmp/jobs'] }, ctx.backendId);
  repositoryId = repository.id;
}, 15_000);

afterAll(async () => {
  await ctx.app.close();
});

describe(JobRepository.name, () => {
  beforeEach(() => {
    ctx.resticMock.forget.mockReset();
  });

  it('runs a queued job and resolves its waiters once complete', async () => {
    const jobs = ctx.module.get(JobRepository);

    const id = await jobs.queue(forget('snapshot-1'));
    const job = await jobs.wait(id);

    expect(job.status).toBe(JobStatus.Complete);
    expect(ctx.resticMock.forget).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'snapshot-1',
      true,
      expect.any(AbortSignal),
    );
  });

  it('resolves a wait on a job that already finished', async () => {
    const jobs = ctx.module.get(JobRepository);

    const id = await jobs.queue(forget('snapshot-1'));
    await jobs.wait(id);

    await expect(jobs.wait(id)).resolves.toMatchObject({ id, status: JobStatus.Complete });
  });

  it('records a failed job and rejects its waiters with the error', async () => {
    const jobs = ctx.module.get(JobRepository);
    ctx.resticMock.forget.mockRejectedValueOnce(new Error('restic forget failed'));

    const id = await jobs.queue(forget('snapshot-1'));

    await expect(jobs.wait(id)).rejects.toThrow('restic forget failed');
    const job = await getJob(id);
    expect(job.status).toBe(JobStatus.Failed);
    expect(job.outcome).toEqual({ errors: ['Error: restic forget failed'] });

    const log = await readFile(join(ctx.statePath, 'logs', 'jobs', `${id}.jsonl`), 'utf8');
    expect(log).toContain('restic forget failed');
  });

  it('records a clear error when restic is missing', async () => {
    const jobs = ctx.module.get(JobRepository);
    ctx.resticMock.forget.mockRejectedValueOnce(new ResticNotFoundError());

    const id = await jobs.queue(forget('snapshot-1'));

    await expect(jobs.wait(id)).rejects.toThrow(RESTIC_NOT_FOUND_MESSAGE);
    const job = await getJob(id);
    expect(job.status).toBe(JobStatus.Failed);
    expect(job.outcome?.errors).toEqual([expect.stringContaining(RESTIC_NOT_FOUND_MESSAGE)]);
  });

  it('does not blame connectivity for a job that finished with warnings', async () => {
    const jobs = ctx.module.get(JobRepository);
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(''));
    const warning = new ResticBackupCommandCouldNotReadSourceDataError('at least one source file could not be read');
    warning.error = [
      {
        message_type: 'error',
        error: {
          message: 'Save(<data/ae04524f63>) returned error, retrying after 575ms: unexpected HTTP response (502)',
        },
      },
    ];
    ctx.resticMock.forget.mockRejectedValueOnce(warning);

    const id = await jobs.queue(forget('snapshot-1'));

    await expect(jobs.wait(id)).rejects.toThrow('at least one source file could not be read');
    const job = await getJob(id);
    expect(job.status).toBe(JobStatus.Warn);
    expect(job.outcome?.errors).not.toContainEqual(expect.stringContaining('Could not reach FUTO Backups'));
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('resolves a stored log path against the current state directory', async () => {
    const jobs = ctx.module.get(JobRepository);
    const moduleConfig = ctx.module.get(ModuleConfigRepository);
    const originalStatePath = ctx.statePath;
    const movedStatePath = await mkdtemp(join(tmpdir(), 'yucca-moved-'));
    const customPathId = await insertJob(
      JobStatus.Complete,
      new Date('2026-10-13T00:00:00.000Z'),
      'logs/custom/elsewhere.jsonl',
    );

    try {
      await expect(jobs.getLogFilePath(customPathId)).resolves.toBe(
        join(originalStatePath, 'logs', 'custom', 'elsewhere.jsonl'),
      );

      moduleConfig.update({ statePath: movedStatePath });

      await expect(jobs.getLogFilePath(customPathId)).resolves.toBe(
        join(movedStatePath, 'logs', 'custom', 'elsewhere.jsonl'),
      );
      const stored = await getJob(customPathId);
      expect(stored.logFilePath).toBe('logs/custom/elsewhere.jsonl');
    } finally {
      moduleConfig.update({ statePath: originalStatePath });
    }
  });

  it('runs one job at a time in queue order', async () => {
    const jobs = ctx.module.get(JobRepository);
    const first = Promise.withResolvers<void>();
    ctx.resticMock.forget.mockImplementationOnce(() => first.promise as never);

    const firstId = await jobs.queue(forget('snapshot-1'));
    const secondId = await jobs.queue(forget('snapshot-2'));

    await expect(getJob(firstId)).resolves.toMatchObject({ status: JobStatus.Running });
    await expect(getJob(secondId)).resolves.toMatchObject({ status: JobStatus.Queued });

    first.resolve();
    await jobs.wait(secondId);

    expect(ctx.resticMock.forget.mock.calls.map((call) => call[3])).toEqual(['snapshot-1', 'snapshot-2']);
  });

  it('leaves jobs queued on a worker without the lock', async () => {
    const jobs = ctx.module.get(JobRepository);
    const moduleConfig = ctx.module.get(ModuleConfigRepository);
    moduleConfig.update({ requireLock: true });

    try {
      const id = await jobs.queue(forget('snapshot-1'));

      await expect(getJob(id)).resolves.toMatchObject({ status: JobStatus.Queued });
      expect(ctx.resticMock.forget).not.toHaveBeenCalled();
    } finally {
      moduleConfig.update({ requireLock: false });
    }
  });

  it('marks jobs left queued or running as incomplete when the lock holder starts', async () => {
    const jobs = ctx.module.get(JobRepository);
    const queuedId = await insertJob(JobStatus.Queued, new Date('2026-10-13T00:00:00.000Z'));
    const runningId = await insertJob(JobStatus.Running, new Date('2026-10-13T00:00:00.000Z'));

    await jobs.start();

    await expect(getJob(queuedId)).resolves.toMatchObject({ status: JobStatus.Incomplete });
    await expect(getJob(runningId)).resolves.toMatchObject({ status: JobStatus.Incomplete });
  });

  it('keeps the queue and runs it when it takes over from a leader that died mid-job', async () => {
    const jobs = ctx.module.get(JobRepository);
    const orphanId = await insertJob(JobStatus.Running, new Date('2026-10-13T00:00:00.000Z'));
    const queuedId = await insertJob(JobStatus.Queued, new Date('2026-10-13T00:00:01.000Z'));
    const waitingOnOrphan = jobs.wait(orphanId);
    const announced = waitForEvent(
      ctx.events,
      'JobUpdate',
      (event) => event.type === 'JobUpdate' && event.jobId === orphanId,
    );

    await jobs.takeOver();

    await expect(announced).resolves.toMatchObject({ job: { status: JobStatus.Incomplete } });
    await expect(waitingOnOrphan).rejects.toThrow(JobStatus.Incomplete);
    await expect(jobs.wait(queuedId)).resolves.toMatchObject({ status: JobStatus.Complete });
  });

  it('settles a waiter when another instance reports the job interrupted', async () => {
    const jobs = ctx.module.get(JobRepository);
    const id = await insertJob(JobStatus.Running, new Date('2026-10-13T00:00:00.000Z'));
    const waiting = jobs.wait(id);

    await ctx.db.updateTable('futo_backups_jobs').set({ status: JobStatus.Incomplete }).where('id', '=', id).execute();
    await jobs.onEvent({ type: 'JobUpdate', jobId: id, repositoryId, job: { status: JobStatus.Incomplete } });

    await expect(waiting).rejects.toThrow(JobStatus.Incomplete);
  });

  it('waits for a job running on another instance to stop when cancelling a repository', async () => {
    const jobs = ctx.module.get(JobRepository);
    const remoteRepositoryId = randomUUID();
    const { id } = await ctx.db
      .insertInto('futo_backups_jobs')
      .values({
        name: JobName.RepositorySnapshotForget,
        repositoryId: remoteRepositoryId,
        data: { repositoryId: remoteRepositoryId, snapshotId: 'snapshot-1' },
        status: JobStatus.Running,
        logFilePath: `logs/jobs/${randomUUID()}.jsonl`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const cancelRequested = waitForEvent(
      ctx.events,
      'JobCancel',
      (event) => event.type === 'JobCancel' && event.jobId === id,
    );
    let returned = false;

    const cancelling = jobs.cancelAll(remoteRepositoryId).then(() => {
      returned = true;
    });
    await cancelRequested;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(returned).toBe(false);

    await ctx.db.updateTable('futo_backups_jobs').set({ status: JobStatus.Cancelled }).where('id', '=', id).execute();
    await jobs.onEvent({
      type: 'JobUpdate',
      jobId: id,
      repositoryId: remoteRepositoryId,
      job: { status: JobStatus.Cancelled },
    });
    await cancelling;

    expect(returned).toBe(true);
  });

  it('stops its running job as interrupted once it is no longer the leader', async () => {
    const jobs = ctx.module.get(JobRepository);
    const started = blockForgetUntilAborted();
    const id = await jobs.queue(forget('snapshot-1'));
    const waiting = jobs.wait(id);
    await started;

    await jobs.stepDown();

    await expect(waiting).rejects.toThrow('stopped being the leader');
    await expect(getJob(id)).resolves.toMatchObject({ status: JobStatus.Incomplete });
  });

  it('keeps the verdict of a leader that took over while the job was still finishing', async () => {
    const jobs = ctx.module.get(JobRepository);
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    ctx.resticMock.forget.mockImplementationOnce(() => {
      started.resolve();
      return finish.promise as never;
    });
    const id = await jobs.queue(forget('snapshot-1'));
    const settled = jobs.wait(id).catch((error: unknown) => error);
    await started.promise;

    await ctx.db.updateTable('futo_backups_jobs').set({ status: JobStatus.Incomplete }).where('id', '=', id).execute();
    finish.resolve();

    await expect(settled).resolves.toBeInstanceOf(Error);
    await expect(getJob(id)).resolves.toMatchObject({ status: JobStatus.Incomplete });
  });

  it('publishes a job as it is queued, started and finished', async () => {
    const jobs = ctx.module.get(JobRepository);
    const events: GatewayEvent[] = [];
    const record = (event: GatewayEvent) => events.push(event);
    ctx.events.on(record);

    try {
      const id = await jobs.queue(forget('snapshot-1'));
      await jobs.wait(id);

      expect(
        events.filter(
          (event) =>
            (event.type === 'JobCreate' && event.job.id === id) || (event.type === 'JobUpdate' && event.jobId === id),
        ),
      ).toEqual([
        { type: 'JobCreate', job: expect.objectContaining({ id, status: JobStatus.Queued, repositoryId }) },
        {
          type: 'JobUpdate',
          jobId: id,
          repositoryId,
          job: expect.objectContaining({ name: JobName.RepositorySnapshotForget, status: JobStatus.Running }),
        },
        {
          type: 'JobUpdate',
          jobId: id,
          repositoryId,
          job: expect.objectContaining({ name: JobName.RepositorySnapshotForget, status: JobStatus.Complete }),
        },
      ]);
    } finally {
      ctx.events.off(record);
    }
  });

  it('reports and publishes the progress of the running job until it finishes', async () => {
    const jobs = ctx.module.get(JobRepository);
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    ctx.resticMock.restore.mockImplementationOnce((...args: unknown[]) => {
      const log = args[5] as (event: object) => void;
      log({ message_type: 'status', percent_done: 0.5, total_bytes: 100, bytes_restored: 50 });
      started.resolve();
      return released.promise as never;
    });

    const id = await jobs.queue({
      name: JobName.RepositoryRestore,
      data: { repositoryId, snapshotId: 'snapshot-1', options: {} },
    });
    await started.promise;

    const progress = { percentDone: 0.5, bytesDone: 50, totalBytes: 100, currentFiles: [] };
    await expect(jobs.get(id)).resolves.toMatchObject({ progress });

    const events: GatewayEvent[] = [];
    const record = (event: GatewayEvent) => events.push(event);
    ctx.events.on(record);
    try {
      jobs.publishProgress();
      jobs.publishProgress();
    } finally {
      ctx.events.off(record);
    }

    expect(events).toEqual([{ type: 'JobTick', jobId: id, repositoryId, progress: expect.objectContaining(progress) }]);

    released.resolve();
    await jobs.wait(id);

    await expect(jobs.get(id)).resolves.toMatchObject({ progress: undefined });
  });

  it('reports the files a backup resumed from an interrupted one while it runs and once it finishes', async () => {
    const jobs = ctx.module.get(JobRepository);
    const { repository } = await ctx.module
      .get(RepositoryService)
      .createRepository({ name: 'Resumed', worm: false, paths: ['/tmp/resumed'] }, ctx.backendId);
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    ctx.resticMock.backup.mockImplementationOnce(async (...args: unknown[]) => {
      const log = args[4] as (event: object) => void;
      log({
        message_type: 'status',
        percent_done: 0.5,
        total_bytes: 100,
        bytes_done: 50,
        files_resumed: 3,
        bytes_resumed: 40,
      });
      started.resolve();
      await released.promise;
      log({
        message_type: 'summary',
        files_new: 5,
        files_changed: 0,
        total_files_processed: 5,
        total_bytes_processed: 100,
        data_added: 60,
        files_resumed: 3,
        bytes_resumed: 40,
        snapshot_id: 'snapshot-resumed',
      });
      return { snapshot_id: 'snapshot-resumed' } as never;
    });

    const id = await jobs.queue({ name: JobName.RepositoryBackup, data: { repositoryId: repository.id } });
    await started.promise;

    const resumed = { filesResumed: 3, bytesResumed: 40 };
    await expect(jobs.get(id)).resolves.toMatchObject({ progress: resumed });

    const events: GatewayEvent[] = [];
    const record = (event: GatewayEvent) => events.push(event);
    ctx.events.on(record);
    try {
      jobs.publishProgress();
    } finally {
      ctx.events.off(record);
    }

    expect(events).toEqual([
      { type: 'JobTick', jobId: id, repositoryId: repository.id, progress: expect.objectContaining(resumed) },
    ]);

    released.resolve();

    await expect(jobs.wait(id)).resolves.toMatchObject({ outcome: { summary: resumed } });
    await expect(getJob(id)).resolves.toMatchObject({ outcome: { summary: resumed } });
  });

  it('keeps a job inserted later but queued earlier behind newer jobs', async () => {
    const jobs = ctx.module.get(JobRepository);

    const newerId = await jobs.queue(forget('snapshot-1'));
    await jobs.wait(newerId);
    const importedId = await insertJob(JobStatus.Complete, new Date('2000-01-01T00:00:00.000Z'));

    const listed = await jobs.getAll(repositoryId);
    const latest = await jobs.getLatest(repositoryId, JobName.RepositorySnapshotForget);

    expect(listed.at(-1)?.id).toBe(importedId);
    expect(latest?.id).not.toBe(importedId);
  });

  it('finds the snapshot and size of the most recent backup that produced one', async () => {
    const jobs = ctx.module.get(JobRepository);
    await expect(jobs.getLastBackup(repositoryId)).resolves.toBeUndefined();

    const inserted = await ctx.db
      .insertInto('futo_backups_jobs')
      .values(
        [
          {
            name: JobName.RepositoryBackup,
            status: JobStatus.Complete,
            snapshotId: 'snapshot-old',
            date: '2100-01-01',
          },
          {
            name: JobName.RepositoryBackup,
            status: JobStatus.Warn,
            snapshotId: 'snapshot-new',
            totalBytes: 5_000_000,
            date: '2100-01-02',
          },
          { name: JobName.RepositoryBackup, status: JobStatus.Failed, snapshotId: undefined, date: '2100-01-03' },
          { name: JobName.RepositoryBackup, status: JobStatus.Incomplete, snapshotId: null, date: '2100-01-04' },
          {
            name: JobName.RepositoryRestore,
            status: JobStatus.Complete,
            snapshotId: 'snapshot-restore',
            date: '2100-01-05',
          },
        ].map(({ name, status, snapshotId, totalBytes, date }) => ({
          name,
          repositoryId,
          data: { repositoryId, snapshotId: 'snapshot-1' },
          status,
          outcome:
            snapshotId === null
              ? null
              : {
                  errors: [],
                  summary: snapshotId
                    ? {
                        type: 'backup' as const,
                        snapshotId,
                        filesNew: 0,
                        filesChanged: 0,
                        totalFilesProcessed: 0,
                        totalBytesProcessed: totalBytes ?? 0,
                      }
                    : undefined,
                },
          logFilePath: 'logs/jobs/backup.jsonl',
          queuedAt: new Date(date + 'T00:00:00.000Z'),
        })),
      )
      .returning('id')
      .execute();

    await expect(jobs.getLastBackup(repositoryId)).resolves.toEqual({
      snapshotId: 'snapshot-new',
      totalBytes: 5_000_000,
    });

    await ctx.db
      .deleteFrom('futo_backups_jobs')
      .where(
        'id',
        'in',
        inserted.map(({ id }) => id),
      )
      .execute();
  });

  describe('getBackupJobs', () => {
    const insertBackupJobs = (
      rows: Array<{
        repositoryId: string;
        status: JobStatus;
        name?: JobName;
        start?: string;
        end?: string;
      }>,
    ) =>
      ctx.db
        .insertInto('futo_backups_jobs')
        .values(
          rows.map(({ repositoryId, status, name = JobName.RepositoryBackup, start, end }) => ({
            name,
            repositoryId,
            data: { repositoryId },
            status,
            logFilePath: `logs/jobs/${randomUUID()}.jsonl`,
            queuedAt: new Date(start ?? end ?? '2100-01-01T00:00:00.000Z'),
            start: start ? new Date(start) : null,
            end: end ? new Date(end) : null,
          })),
        )
        .returning(['id', 'status'])
        .execute();

    const withoutDispatch = async (test: () => Promise<void>) => {
      const moduleConfig = ctx.module.get(ModuleConfigRepository);
      moduleConfig.update({ requireLock: true });
      try {
        await test();
      } finally {
        moduleConfig.update({ requireLock: false });
        await ctx.db.deleteFrom('futo_backups_jobs').where('repositoryId', 'like', 'backup-state-%').execute();
      }
    };

    it('reports the running backup over a queued one and the newest finished run that started', () =>
      withoutDispatch(async () => {
        const [, running, , failed] = await insertBackupJobs([
          { repositoryId: 'backup-state-1', status: JobStatus.Queued },
          { repositoryId: 'backup-state-1', status: JobStatus.Running, start: '2100-01-05T00:00:00.000Z' },
          {
            repositoryId: 'backup-state-1',
            status: JobStatus.Complete,
            start: '2100-01-01T00:00:00.000Z',
            end: '2100-01-01T01:00:00.000Z',
          },
          {
            repositoryId: 'backup-state-1',
            status: JobStatus.Failed,
            start: '2100-01-02T00:00:00.000Z',
            end: '2100-01-02T01:00:00.000Z',
          },
          { repositoryId: 'backup-state-1', status: JobStatus.Cancelled, end: '2100-01-03T00:00:00.000Z' },
          {
            repositoryId: 'backup-state-1',
            name: JobName.RepositoryPrune,
            status: JobStatus.Complete,
            start: '2100-01-04T00:00:00.000Z',
            end: '2100-01-04T01:00:00.000Z',
          },
        ]);

        const backupJobs = await ctx.module.get(JobRepository).getBackupJobs('backup-state-1');

        expect(backupJobs.get('backup-state-1')).toEqual({
          active: expect.objectContaining({ id: running.id, status: JobStatus.Running }),
          lastFinished: expect.objectContaining({ id: failed.id, status: JobStatus.Failed }),
        });
      }));

    it('reports a queued backup when none is running', () =>
      withoutDispatch(async () => {
        const [queued] = await insertBackupJobs([{ repositoryId: 'backup-state-1', status: JobStatus.Queued }]);

        const backupJobs = await ctx.module.get(JobRepository).getBackupJobs('backup-state-1');

        expect(backupJobs.get('backup-state-1')).toEqual({
          active: expect.objectContaining({ id: queued.id, status: JobStatus.Queued }),
        });
      }));

    it('reports every repository at once, each with its own latest run', () =>
      withoutDispatch(async () => {
        const [first, second] = await insertBackupJobs([
          {
            repositoryId: 'backup-state-1',
            status: JobStatus.Incomplete,
            start: '2100-01-01T00:00:00.000Z',
            end: '2100-01-01T01:00:00.000Z',
          },
          {
            repositoryId: 'backup-state-2',
            status: JobStatus.Complete,
            start: '2100-01-02T00:00:00.000Z',
            end: '2100-01-02T01:00:00.000Z',
          },
          {
            repositoryId: 'backup-state-2',
            status: JobStatus.Warn,
            start: '2099-01-01T00:00:00.000Z',
            end: '2099-01-01T01:00:00.000Z',
          },
        ]);

        const backupJobs = await ctx.module.get(JobRepository).getBackupJobs();

        expect(backupJobs.get('backup-state-1')).toEqual({
          lastFinished: expect.objectContaining({ id: first.id, status: JobStatus.Incomplete }),
        });
        expect(backupJobs.get('backup-state-2')).toEqual({
          lastFinished: expect.objectContaining({ id: second.id, status: JobStatus.Complete }),
        });
      }));
  });

  it('lists the jobs of a repository newest first, without their data', async () => {
    const jobs = ctx.module.get(JobRepository);

    const firstId = await jobs.queue(forget('snapshot-1'));
    const secondId = await jobs.queue(forget('snapshot-2'));
    await jobs.wait(secondId);

    const listed = await jobs.getAll(repositoryId);

    expect(listed.findIndex((job) => job.id === secondId)).toBeLessThan(listed.findIndex((job) => job.id === firstId));
    expect(listed[0]).not.toHaveProperty('data');
  });

  it('runs a job queued by another worker once that worker announces it', async () => {
    const jobs = ctx.module.get(JobRepository);
    const moduleConfig = ctx.module.get(ModuleConfigRepository);
    moduleConfig.update({ requireLock: true });
    const id = await jobs.queue(forget('snapshot-1'));
    moduleConfig.update({ requireLock: false });

    await jobs.onEvent({
      type: 'JobCreate',
      job: { id, name: JobName.RepositorySnapshotForget, repositoryId, status: JobStatus.Queued, queuedAt: '' },
    });

    await expect(jobs.wait(id)).resolves.toMatchObject({ id, status: JobStatus.Complete });
  });

  it('settles a waiter when another worker reports the job finished', async () => {
    const jobs = ctx.module.get(JobRepository);
    const remoteId = await insertJob(JobStatus.Running, new Date('2026-10-14T00:00:00.000Z'));

    const waiting = jobs.wait(remoteId);
    await ctx.db
      .updateTable('futo_backups_jobs')
      .set({ status: JobStatus.Complete })
      .where('id', '=', remoteId)
      .execute();
    await jobs.onEvent({
      type: 'JobUpdate',
      jobId: remoteId,
      repositoryId,
      job: { status: JobStatus.Complete },
    });

    await expect(waiting).resolves.toMatchObject({ id: remoteId, status: JobStatus.Complete });
  });

  it('queues a batch in order and announces every job', async () => {
    const jobs = ctx.module.get(JobRepository);
    const created: string[] = [];
    const record = (event: GatewayEvent) => {
      if (event.type === 'JobCreate') {
        created.push(event.job.id);
      }
    };
    ctx.events.on(record);

    try {
      const ids = await jobs.queueAll([forget('snapshot-1'), forget('snapshot-2'), forget('snapshot-3')]);
      await Promise.all(ids.map((id) => jobs.wait(id)));

      expect(created.filter((id) => ids.includes(id))).toEqual(ids);
      expect(ctx.resticMock.forget.mock.calls.map((call) => call[3])).toEqual([
        'snapshot-1',
        'snapshot-2',
        'snapshot-3',
      ]);
    } finally {
      ctx.events.off(record);
    }
  });

  it('queues nothing for an empty batch', async () => {
    const jobs = ctx.module.get(JobRepository);

    await expect(jobs.queueAll([])).resolves.toEqual([]);
  });

  it('cancels a queued job and rejects its waiters', async () => {
    const jobs = ctx.module.get(JobRepository);
    const release = Promise.withResolvers<void>();
    ctx.resticMock.forget.mockImplementationOnce(() => release.promise as never);

    const runningId = await jobs.queue(forget('snapshot-1'));
    const queuedId = await jobs.queue(forget('snapshot-2'));
    const waiting = jobs.wait(queuedId);

    await jobs.cancel(queuedId);

    await expect(waiting).rejects.toThrow('Cancelled by user action');
    await expect(getJob(queuedId)).resolves.toMatchObject({ status: JobStatus.Cancelled });

    release.resolve();
    await jobs.wait(runningId);
    expect(ctx.resticMock.forget.mock.calls.map((call) => call[3])).toEqual(['snapshot-1']);
  });

  it('stops a running job through its abort signal', async () => {
    const jobs = ctx.module.get(JobRepository);
    const started = blockForgetUntilAborted();

    const id = await jobs.queue(forget('snapshot-1'));
    const waiting = jobs.wait(id);
    await started;

    await jobs.cancel(id);

    await expect(waiting).rejects.toThrow('Cancelled by user action');
    await expect(getJob(id)).resolves.toMatchObject({ status: JobStatus.Cancelled });
  });

  it('stops a running job when another worker asks for the cancel', async () => {
    const jobs = ctx.module.get(JobRepository);
    const started = blockForgetUntilAborted();

    const id = await jobs.queue(forget('snapshot-1'));
    const waiting = jobs.wait(id);
    await started;

    await jobs.onEvent({ type: 'JobCancel', jobId: id });

    await expect(waiting).rejects.toThrow('Cancelled by user action');
  });

  it('rejects cancelling an unknown job', async () => {
    const jobs = ctx.module.get(JobRepository);

    await expect(jobs.cancel(randomUUID())).rejects.toThrow('Job not found');
  });

  it('cancels the jobs of a repository before it is deleted', async () => {
    const jobs = ctx.module.get(JobRepository);
    const repositoryService = ctx.module.get(RepositoryService);
    const { repository } = await repositoryService.createRepository(
      { name: 'Doomed', worm: false, paths: ['/tmp/doomed'] },
      ctx.backendId,
    );
    const started = blockForgetUntilAborted();

    const runningId = await jobs.queue({
      name: JobName.RepositorySnapshotForget,
      data: { repositoryId: repository.id, snapshotId: 'snapshot-1' },
    });
    const queuedId = await jobs.queue({
      name: JobName.RepositorySnapshotForget,
      data: { repositoryId: repository.id, snapshotId: 'snapshot-2' },
    });
    const settling = Promise.allSettled([jobs.wait(runningId), jobs.wait(queuedId)]);
    await started;

    await repositoryService.deleteRepository(repository.id);

    const settled = await settling;
    expect(settled.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(await jobs.getAll(repository.id)).toEqual([]);
  });
});

const restorePoint = async (failStateRestore = false) => {
  ctx.module.get(ModuleConfigRepository).update({
    databaseHooks: {
      tagName: 'yucca.v1.stateDumpFileName',
      dump: () => Promise.resolve('state.dump'),
      restore: async () => {
        await ctx.db.deleteFrom('futo_backups_jobs').where('name', '=', JobName.RepositoryRestoreFromPoint).execute();
        await ctx.module.get(ConfigRepository).skipExtraConfig();
      },
    },
  });
  ctx.resticMock.snapshot.mockResolvedValue([
    { id: 'snapshot-1', time: new Date(), tags: ['yucca.v1.stateDumpFileName=state.dump'] },
  ] as never);
  ctx.resticMock.restore.mockImplementation((async (...args: unknown[]) => {
    const { target } = args[4] as { target?: string };
    if (!target) {
      return;
    }

    if (failStateRestore) {
      throw new Error('restic restore failed');
    }

    await mkdir(join(target, 'state'), { recursive: true });
  }) as never);

  const { jobId } = await ctx.module
    .get(RepositoryService)
    .restoreFromPoint('remote-repository', 'snapshot-1', ctx.backendId, {
      include: ['/photos'],
      yuccaConfig: 'state',
    });

  return jobId;
};

const marker = () =>
  ctx.db
    .selectFrom('futo_backups_config')
    .select('value')
    .where('key', '=', ConfigurationKey.SkippedOnboardingExtraConfig)
    .executeTakeFirst();

const restoreJobId = async () => (await ctx.module.get(OnboardingService).onboardingStatus()).restoreJobId;

describe('restore from point', () => {
  afterEach(async () => {
    ctx.resticMock.restore.mockReset();
    ctx.resticMock.snapshot.mockResolvedValue([] as never);
    ctx.module.get(ModuleConfigRepository).update({ databaseHooks: undefined });
    await ctx.db
      .deleteFrom('futo_backups_config')
      .where('key', 'in', [ConfigurationKey.SkippedOnboardingExtraConfig, ConfigurationKey.RestoreAwaitingContinue])
      .execute();
  });

  it('restores the files and the previous install state for a repository not yet known locally', async () => {
    const jobs = ctx.module.get(JobRepository);

    const jobId = await restorePoint();
    await expect(jobs.wait(jobId)).resolves.toMatchObject({ id: jobId, status: JobStatus.Complete });

    expect(ctx.resticMock.restore).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'snapshot-1',
      { include: ['/photos'] },
      expect.anything(),
      expect.any(AbortSignal),
    );
    await expect(marker()).resolves.toEqual({ value: { isSkipped: true } });
    await expect(getJob(jobId)).resolves.toMatchObject({ status: JobStatus.Complete });
  });

  it('fails without touching the current state when the state restore fails', async () => {
    const jobs = ctx.module.get(JobRepository);

    const jobId = await restorePoint(true);
    await expect(jobs.wait(jobId)).rejects.toThrow('restic restore failed');

    await expect(marker()).resolves.toBeUndefined();
    await expect(getJob(jobId)).resolves.toMatchObject({ status: JobStatus.Failed });
    await expect(restoreJobId()).resolves.toBeUndefined();
  });

  it('keeps offering a finished restore after a job queued behind it runs', async () => {
    const jobs = ctx.module.get(JobRepository);
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    ctx.resticMock.restore.mockImplementationOnce(() => {
      started.resolve();
      return released.promise as never;
    });

    const { jobId } = await ctx.module
      .get(RepositoryService)
      .restoreFromPoint('remote-repository', 'snapshot-1', ctx.backendId, { include: ['/photos'] });
    await started.promise;
    const laterId = await jobs.queue(forget('snapshot-1'));

    released.resolve();
    await jobs.wait(jobId);
    await jobs.wait(laterId);

    await expect(restoreJobId()).resolves.toBe(jobId);
  });

  it('keeps the restore visible to every worker once the previous install state replaces the database', async () => {
    const jobs = ctx.module.get(JobRepository);
    const bootstrapService = ctx.module.get(BootstrapService);
    const runBootstrap = bootstrapService.onApplicationBootstrap.bind(bootstrapService);
    const swapped = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const bootstrap = jest.spyOn(bootstrapService, 'onApplicationBootstrap').mockImplementationOnce(async () => {
      await runBootstrap();
      swapped.resolve();
      await released.promise;
    });

    try {
      const jobId = await restorePoint();
      await swapped.promise;

      await expect(marker()).resolves.toEqual({ value: { isSkipped: true } });
      await expect(getJob(jobId)).resolves.toMatchObject({ status: JobStatus.Running });
      await expect(jobs.get(jobId)).resolves.toMatchObject({ id: jobId, status: JobStatus.Running });
      await expect(restoreJobId()).resolves.toBe(jobId);

      released.resolve();
      await jobs.wait(jobId);

      await expect(restoreJobId()).resolves.toBe(jobId);

      await jobs.wait(await jobs.queue(forget('snapshot-1')));

      await expect(restoreJobId()).resolves.toBe(jobId);

      await ctx.module.get(OnboardingService).continueAfterRestore();

      await expect(restoreJobId()).resolves.toBeUndefined();
    } finally {
      bootstrap.mockRestore();
    }
  });

  it('rejects a second restore while one is running', async () => {
    const jobs = ctx.module.get(JobRepository);
    const repositoryService = ctx.module.get(RepositoryService);
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    ctx.resticMock.restore.mockImplementationOnce(() => {
      started.resolve();
      return released.promise as never;
    });

    const { jobId } = await repositoryService.restoreFromPoint('remote-repository', 'snapshot-1', ctx.backendId, {
      include: ['/photos'],
    });
    await started.promise;

    await expect(
      repositoryService.restoreFromPoint('remote-repository', 'snapshot-2', ctx.backendId, { include: ['/photos'] }),
    ).rejects.toThrow('A restore is already in progress');

    released.resolve();
    await jobs.wait(jobId);
  });

  it('rejects a second restore while one is queued', async () => {
    const jobs = ctx.module.get(JobRepository);
    const repositoryService = ctx.module.get(RepositoryService);
    const started = blockForgetUntilAborted();

    const forgetId = await jobs.queue(forget('snapshot-1'));
    await started;
    const { jobId } = await repositoryService.restoreFromPoint('remote-repository', 'snapshot-1', ctx.backendId, {
      include: ['/photos'],
    });
    const laterId = await jobs.queue(forget('snapshot-2'));

    await expect(restoreJobId()).resolves.toBe(jobId);
    await expect(
      repositoryService.restoreFromPoint('remote-repository', 'snapshot-2', ctx.backendId, { include: ['/photos'] }),
    ).rejects.toThrow('A restore is already in progress');

    await jobs.cancel(forgetId);
    await jobs.wait(jobId);
    await jobs.wait(laterId);
  });

  it('queues only one of two restores requested at the same time', async () => {
    const jobs = ctx.module.get(JobRepository);
    const repositoryService = ctx.module.get(RepositoryService);
    const started = blockForgetUntilAborted();

    const forgetId = await jobs.queue(forget('snapshot-1'));
    await started;
    const results = await Promise.allSettled(
      ['snapshot-1', 'snapshot-2'].map((snapshotId) =>
        repositoryService.restoreFromPoint('remote-repository', snapshotId, ctx.backendId, { include: ['/photos'] }),
      ),
    );

    expect(results.map((result) => result.status).toSorted()).toEqual(['fulfilled', 'rejected']);

    await jobs.cancel(forgetId);
    for (const result of results) {
      if (result.status === 'fulfilled') {
        await jobs.wait(result.value.jobId);
      }
    }
  });
});

describe('support sessions', () => {
  it('makes repository deletion wait for a job that is still finishing its support session', async () => {
    const jobs = ctx.module.get(JobRepository);
    const repositoryService = ctx.module.get(RepositoryService);
    await ctx.module
      .get(ConfigRepository)
      .setSupportMode({ remainingRuns: 1, streamToFuto: false, includePaths: false });
    const { repository } = await repositoryService.createRepository(
      { name: 'Finishing', worm: false, paths: ['/tmp/finishing'] },
      ctx.backendId,
    );
    const finishing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const finish = jest.spyOn(SupportSession.prototype, 'finish').mockImplementationOnce(async () => {
      finishing.resolve();
      await release.promise;
      return { droppedLines: 0, localDroppedLines: 0 };
    });

    try {
      const jobId = await jobs.queue({
        name: JobName.RepositorySnapshotForget,
        data: { repositoryId: repository.id, snapshotId: 'snapshot-1' },
      });
      const settled = jobs.wait(jobId).catch(() => undefined);
      await finishing.promise;

      let deleted = false;
      const deletion = repositoryService.deleteRepository(repository.id).then(() => (deleted = true));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(deleted).toBe(false);

      release.resolve();
      await deletion;
      await settled;

      expect(await jobs.getAll(repository.id)).toEqual([]);
    } finally {
      finish.mockRestore();
    }
  });

  it('runs a job in support mode once per remaining run and keeps its verbose log next to the job log', async () => {
    const jobs = ctx.module.get(JobRepository);
    const config = ctx.module.get(ConfigRepository);
    await config.setSupportMode({ remainingRuns: 1, streamToFuto: false, includePaths: false });

    const supported = await jobs.queue(forget('snapshot-1'));
    await jobs.wait(supported);
    const unsupported = await jobs.queue(forget('snapshot-1'));
    await jobs.wait(unsupported);

    const supportedJob = await getJob(supported);
    const unsupportedJob = await getJob(unsupported);
    expect(supportedJob.outcome).toMatchObject({
      support: { droppedLines: 0, localDroppedLines: 0 },
    });
    expect(unsupportedJob.outcome).not.toHaveProperty('support');
    await expect(access(join(ctx.statePath, 'logs', 'jobs', `${supported}.support.jsonl`))).resolves.toBeUndefined();
    await expect(access(join(ctx.statePath, 'logs', 'jobs', `${unsupported}.support.jsonl`))).rejects.toThrow();
    await expect(config.getSupportMode()).resolves.toMatchObject({ remainingRuns: 0 });
  });
});
