import {
  createRepository,
  createResticUrl,
  createTicket,
  getRepositories,
  getRepository,
  submitMetricBackupEnd,
  submitMetricBackupStart,
  updateRepository,
} from '@futo-org/backups-api-client';
import {
  ResticBackupCommandCouldNotReadSourceDataError,
  ResticRepositoryDoesNotExistError,
  ResticWrongPasswordError,
} from '@futo-org/restic-wrapper';
import { jest } from '@jest/globals';
import { BadRequestException, GoneException, NotFoundException } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir } from 'node:fs/promises';
import { LocalBackend } from '../src/backends/local.backend.js';
import { S3Backend } from '../src/backends/s3.backend.js';
import { BackendType, JobName, TaskStatus, TicketAction } from '../src/enum.js';
import { ResticProxyPool } from '../src/proxy/resticProxyPool.js';
import { BackendRepository } from '../src/repositories/backend.repository.js';
import { ConfigRepository, toResticPassword } from '../src/repositories/config.repository.js';
import { JobRepository } from '../src/repositories/job.repository.js';
import { ModuleConfigRepository } from '../src/repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../src/repositories/repository.repository.js';
import { RepositoryIntegrationImmichRepository } from '../src/repositories/repositoryIntegrationImmich.repository.js';
import { AuthService } from '../src/services/auth.service.js';
import { IntegrationsService } from '../src/services/integrations.service.js';
import { RepositoryService } from '../src/services/repository.service.js';
import { ScheduleService } from '../src/services/schedule.service.js';
import { TelemetryService } from '../src/services/telemetry.service.js';
import { YuccaService } from '../src/services/yucca.service.js';
import {
  ResticNotFoundError,
  RestoreOnlyRepositoryError,
  ScopedExcludesUnsupportedError,
} from '../src/utils/errors.js';
import { newDatabaseHooksMock, newImmichHooksMock } from './mocks.js';
import { createTestingModule, TestContext, waitFor, waitForEvent } from './testUtils.js';

let ctx: TestContext;

const configureImmich = async (databaseHooks: Partial<ReturnType<typeof newDatabaseHooksMock>>) => {
  const integrationsService = ctx.module.get(IntegrationsService);
  const moduleConfig = ctx.module.get(ModuleConfigRepository);
  const immichRepository = ctx.module.get(RepositoryIntegrationImmichRepository);

  moduleConfig.update({
    databaseHooks: { ...newDatabaseHooksMock(), ...databaseHooks },
    immichIntegration: {
      dataPath: '/data/immich',
      dataFolders: ['upload'],
      libraries: [],
      hooks: newImmichHooksMock(),
    },
  });

  await integrationsService.configureImmichIntegration({
    name: 'Immich Backup',
    worm: false,
    cron: '0 2 * * *',
    dataFolders: ['upload'],
    backupConfiguration: false,
    libraries: ['all'],
  });

  const integration = await immichRepository.get();

  return {
    repositoryId: integration!.id,
    teardown: async () => {
      await immichRepository.delete();
      moduleConfig.update({ databaseHooks: undefined, immichIntegration: undefined });
    },
  };
};

const backupWithHooks = async (databaseHooks: Partial<ReturnType<typeof newDatabaseHooksMock>>) => {
  const repositoryService = ctx.module.get(RepositoryService);
  const { repositoryId, teardown } = await configureImmich(databaseHooks);

  try {
    const { jobId } = await repositoryService.createBackup(repositoryId);
    await ctx.module.get(JobRepository).wait(jobId);
  } finally {
    await teardown();
  }
};

const restoreSnapshotTaggedWith = async (tags: string[] | undefined) => {
  const { repositoryId, teardown } = await configureImmich({});
  ctx.resticMock.snapshot.mockResolvedValue([{ id: 'snapshot-1', time: new Date(), tags }] as never);

  try {
    const { task, immichBackupFileName } = await ctx.module
      .get(YuccaService)
      .restoreSnapshotInplace(repositoryId, 'snapshot-1');
    await task;
    return immichBackupFileName;
  } finally {
    await teardown();
  }
};

beforeAll(async () => {
  ctx = await createTestingModule();
}, 15_000);

afterAll(async () => {
  await ctx.app.close();
});

describe('Repository', () => {
  beforeEach(() => {
    ctx.resticMock.backup.mockReset();
    ctx.resticMock.forget.mockReset();
    ctx.resticMock.stats.mockResolvedValue({ total_size: 1024, snapshots_count: 1 });
  });

  it('runs a forget requested during a backup once the backup finishes', async () => {
    const repositoryService = ctx.module.get(RepositoryService);

    const { repository } = await repositoryService.createRepository(
      { name: 'Queued Repo', worm: false, paths: ['/tmp/queued'] },
      ctx.backendId,
    );

    const backupRunning = Promise.withResolvers<void>();
    const releaseBackup = Promise.withResolvers<void>();
    ctx.resticMock.backup.mockImplementationOnce(() => {
      backupRunning.resolve();
      return releaseBackup.promise as never;
    });

    const backup = await repositoryService.createBackup(repository.id);
    await backupRunning.promise;

    const queuedJob = waitForEvent(ctx.events, 'JobCreate');
    const forget = repositoryService.forgetSnapshot(repository.id, 'snapshot-1');
    await queuedJob;
    expect(ctx.resticMock.forget).not.toHaveBeenCalled();

    releaseBackup.resolve();
    await ctx.module.get(JobRepository).wait(backup.jobId);
    await forget;

    expect(ctx.resticMock.forget).toHaveBeenCalledTimes(1);
    expect(ctx.resticMock.backup.mock.invocationCallOrder[0]).toBeLessThan(
      ctx.resticMock.forget.mock.invocationCallOrder[0],
    );
  });

  it('uses the snapshot of the previous backup as the parent of the next one', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const jobs = ctx.module.get(JobRepository);

    const { repository } = await repositoryService.createRepository(
      { name: 'Parent Repo', worm: false, paths: ['/tmp/parent'] },
      ctx.backendId,
    );

    ctx.resticMock.backup.mockImplementationOnce((...args: unknown[]) => {
      const log = args[4] as (event: object) => void;
      log({ message_type: 'summary', files_new: 1, files_changed: 0, snapshot_id: 'snapshot-a' });
      return Promise.resolve({ snapshot_id: 'snapshot-a' }) as never;
    });
    ctx.resticMock.snapshot.mockResolvedValue([{ id: 'snapshot-a', time: new Date() }] as never);

    const first = await repositoryService.createBackup(repository.id);
    await jobs.wait(first.jobId);
    const second = await repositoryService.createBackup(repository.id);
    await jobs.wait(second.jobId);

    expect(ctx.resticMock.backup).toHaveBeenCalledTimes(2);
    expect(ctx.resticMock.backup.mock.calls[0][7]).toBeUndefined();
    expect(ctx.resticMock.backup.mock.calls[1][7]).toBe('snapshot-a');
    expect(ctx.resticMock.snapshot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'snapshot-a',
      expect.any(AbortSignal),
    );
  });

  it('refuses to save exclusions that restic cannot apply', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    ctx.resticMock.supportsScopedExcludes.mockResolvedValue(false);

    try {
      await expect(
        repositoryService.createRepository(
          { name: 'Excluding Repo', worm: false, paths: ['/tmp/excluding'], excludePatterns: ['node_modules'] },
          ctx.backendId,
        ),
      ).rejects.toThrow(ScopedExcludesUnsupportedError);

      const { repository } = await repositoryService.createRepository(
        { name: 'Plain Repo', worm: false, paths: ['/tmp/plain'] },
        ctx.backendId,
      );
      await expect(
        repositoryService.updateRepository(repository.id, { excludePaths: ['/tmp/plain/cache'] }),
      ).rejects.toThrow(ScopedExcludesUnsupportedError);
      await expect(repositoryService.updateRepository(repository.id, { name: 'Plain Repo' })).resolves.toBeDefined();
    } finally {
      ctx.resticMock.supportsScopedExcludes.mockResolvedValue(true);
    }
  });

  it('rejects backup when no paths are configured', async () => {
    const repositoryService = ctx.module.get(RepositoryService);

    const { repository } = await repositoryService.createRepository(
      { name: 'No Paths Repo', worm: false },
      ctx.backendId,
    );

    await expect(repositoryService.createBackup(repository.id)).rejects.toThrow('Missing configuration paths');
  });

  it('skips the metrics update when restic stats fails and there is nothing else to save', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const telemetry = jest.spyOn(ctx.module.get(TelemetryService), 'submitStructuredLog');

    const { repository } = await repositoryService.createRepository(
      { name: 'Stats Failure Repo', worm: false },
      ctx.backendId,
    );
    ctx.resticMock.stats.mockRejectedValueOnce(new Error('stats failed'));

    await repositoryService.updateLocalMetrics(repository.id, {
      resticParameters: {
        endpoint: 'http://restic.test',
        key: new Uint8Array(),
        placement: { siteCode: null, storageClusterCode: null },
      },
    });

    expect(telemetry).toHaveBeenCalledWith('Failed to read repository stats', expect.anything());
    expect(telemetry).not.toHaveBeenCalledWith('Failed to update repository metrics', expect.anything());
  });

  it('updates metrics after successful backup', async () => {
    const repositoryService = ctx.module.get(RepositoryService);

    const { repository } = await repositoryService.createRepository(
      { name: 'Metrics Repo', worm: false, paths: ['/tmp/metrics'] },
      ctx.backendId,
    );

    const statusEvent = waitForEvent(
      ctx.events,
      'RepositoryUpdate',
      (event) => event.type === 'RepositoryUpdate' && event.repositoryId === repository.id,
    );
    const sizeEvent = waitForEvent(
      ctx.events,
      'RepositoryUpdate',
      (event) =>
        event.type === 'RepositoryUpdate' &&
        event.repositoryId === repository.id &&
        event.repository.metrics?.sizeBytes === 1024,
    );

    const { jobId } = await repositoryService.createBackup(repository.id);
    await ctx.module.get(JobRepository).wait(jobId);

    expect(jobId).toEqual(expect.any(String));

    await expect(statusEvent).resolves.toEqual(
      expect.objectContaining({
        type: 'RepositoryUpdate',
        repositoryId: repository.id,
        repository: expect.objectContaining({
          metrics: expect.objectContaining({
            sizeBytes: 0,
            lastBackup: expect.any(String),
            lastBackupStatus: TaskStatus.Complete,
          }),
        }),
      }),
    );

    await expect(sizeEvent).resolves.toEqual(
      expect.objectContaining({
        type: 'RepositoryUpdate',
        repositoryId: repository.id,
        repository: expect.objectContaining({
          metrics: expect.objectContaining({
            sizeBytes: 1024,
            lastBackup: expect.any(String),
            lastBackupStatus: TaskStatus.Complete,
          }),
        }),
      }),
    );
  });

  describe('Immich integration hooks', () => {
    it('passes the task abort signal to the database backup hook and tags the snapshot', async () => {
      const dump = jest.fn().mockResolvedValue('dump.sql.gz');

      await backupWithHooks({ dump });

      expect(dump).toHaveBeenCalledWith(expect.any(AbortSignal));
      expect(ctx.resticMock.backup).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.any(AbortSignal),
        ['yucca.v1.immichBackupFileName=dump.sql.gz'],
        undefined,
        false,
        expect.any(Array),
      );
    });

    it('runs cleanup after the backup succeeds', async () => {
      const cleanup = jest.fn();

      await backupWithHooks({
        dump: jest.fn().mockResolvedValue('dump.sql.gz'),
        cleanup,
      });

      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(cleanup.mock.invocationCallOrder[0]).toBeGreaterThan(ctx.resticMock.backup.mock.invocationCallOrder[0]);
    });

    it('skips cleanup when the backup fails', async () => {
      const cleanup = jest.fn();
      ctx.resticMock.backup.mockRejectedValue(new Error('Backup failed'));

      await expect(backupWithHooks({ cleanup })).rejects.toThrow('Backup failed');

      expect(cleanup).not.toHaveBeenCalled();
    });

    it('still backs up without a tag and finishes with a warning when the database backup hook fails', async () => {
      const metricsEvent = waitForEvent(
        ctx.events,
        'RepositoryUpdate',
        (event) => event.type === 'RepositoryUpdate' && event.repository.metrics?.lastBackupStatus === TaskStatus.Warn,
      );

      await expect(
        backupWithHooks({ dump: jest.fn().mockRejectedValue(new Error('pg_dump failed')) }),
      ).rejects.toMatchObject({
        message: 'Task finished with warnings',
        errors: [expect.objectContaining({ message: 'Database dump failed: Error: pg_dump failed' })],
      });

      await expect(metricsEvent).resolves.toEqual(
        expect.objectContaining({
          repository: expect.objectContaining({
            metrics: expect.objectContaining({ lastBackupStatus: TaskStatus.Warn }),
          }),
        }),
      );
      expect(ctx.resticMock.backup).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.any(AbortSignal),
        [],
        undefined,
        false,
        expect.any(Array),
      );
    });

    it('finishes with a warning when cleanup rejects', async () => {
      await expect(
        backupWithHooks({ cleanup: jest.fn().mockRejectedValue(new Error('locked')) }),
      ).rejects.toMatchObject({
        errors: [expect.objectContaining({ message: 'Database backup cleanup failed: Error: locked' })],
      });
    });

    it('collects every hook failure into one warning', async () => {
      await expect(
        backupWithHooks({
          dump: jest.fn().mockRejectedValue(new Error('pg_dump failed')),
          cleanup: jest.fn().mockRejectedValue(new Error('locked')),
        }),
      ).rejects.toMatchObject({
        errors: [
          expect.objectContaining({ message: 'Database dump failed: Error: pg_dump failed' }),
          expect.objectContaining({ message: 'Database backup cleanup failed: Error: locked' }),
        ],
      });
    });
  });

  describe('in-place snapshot restore', () => {
    it('returns the database dump file name tagged on the snapshot', async () => {
      await expect(
        restoreSnapshotTaggedWith(['other=value', 'yucca.v1.immichBackupFileName=dump.sql.gz']),
      ).resolves.toBe('dump.sql.gz');
    });

    it('returns no database dump file name for an untagged snapshot', async () => {
      await expect(restoreSnapshotTaggedWith(undefined)).resolves.toBeUndefined();
    });
  });

  it('sets lastBackupStatus to failed on failure', async () => {
    const repositoryService = ctx.module.get(RepositoryService);

    const { repository } = await repositoryService.createRepository(
      { name: 'Fail Metrics Repo', worm: false, paths: ['/tmp/fail-metrics'] },
      ctx.backendId,
    );

    ctx.resticMock.backup.mockRejectedValue(new Error('Backup failed'));

    const metricsEvent = waitForEvent(
      ctx.events,
      'RepositoryUpdate',
      (event) => event.type === 'RepositoryUpdate' && event.repositoryId === repository.id,
    );

    const { jobId } = await repositoryService.createBackup(repository.id);
    await ctx.module
      .get(JobRepository)
      .wait(jobId)
      .catch(() => {});

    const event = await metricsEvent;
    expect(event).toEqual(
      expect.objectContaining({
        type: 'RepositoryUpdate',
        repositoryId: repository.id,
        repository: expect.objectContaining({
          metrics: expect.objectContaining({
            lastBackup: expect.any(String),
            lastBackupStatus: TaskStatus.Failed,
          }),
        }),
      }),
    );
  });

  it('reports warn without rejecting when source data could not be read', async () => {
    const repositoryService = ctx.module.get(RepositoryService);

    const { repository } = await repositoryService.createRepository(
      { name: 'Warn Metrics Repo', worm: false, paths: ['/tmp/warn-metrics'] },
      ctx.backendId,
    );

    ctx.resticMock.backup.mockRejectedValue(new ResticBackupCommandCouldNotReadSourceDataError('unreadable'));

    const metricsEvent = waitForEvent(
      ctx.events,
      'RepositoryUpdate',
      (event) => event.type === 'RepositoryUpdate' && event.repositoryId === repository.id,
    );

    const { jobId } = await repositoryService.createBackup(repository.id);
    await ctx.module
      .get(JobRepository)
      .wait(jobId)
      .catch(() => {});

    await expect(metricsEvent).resolves.toEqual(
      expect.objectContaining({
        type: 'RepositoryUpdate',
        repositoryId: repository.id,
        repository: expect.objectContaining({
          metrics: expect.objectContaining({
            lastBackup: expect.any(String),
            lastBackupStatus: TaskStatus.Warn,
          }),
        }),
      }),
    );
  });

  it('skips pruning after a backup with warnings', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const jobs = ctx.module.get(JobRepository);

    const { repository } = await repositoryService.createRepository(
      { name: 'Warn Prune Repo', worm: false, paths: ['/tmp/warn-prune'] },
      ctx.backendId,
    );

    ctx.resticMock.backup.mockRejectedValueOnce(new ResticBackupCommandCouldNotReadSourceDataError('unreadable'));

    const { jobId } = await repositoryService.createBackup(repository.id);
    await expect(jobs.wait(jobId)).rejects.toThrow('Task finished with warnings');

    const queued = await jobs.getAll(repository.id);
    const names = queued.map((job) => job.name);
    expect(names).not.toContain(JobName.RepositoryPrune);
    expect(names).toContain(JobName.RepositorySyncMetrics);
  });

  it('leaves the metrics sync to the prune when a backup queues one', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const jobs = ctx.module.get(JobRepository);

    const { repository } = await repositoryService.createRepository(
      { name: 'Prune Sync Repo', worm: false, paths: ['/tmp/prune-sync'] },
      ctx.backendId,
    );

    const { jobId } = await repositoryService.createBackup(repository.id);
    await jobs.wait(jobId);
    const queued = await jobs.getAll(repository.id);
    await Promise.allSettled(queued.map((job) => jobs.wait(job.id)));

    const all = await jobs.getAll(repository.id);
    const names = all.map((job) => job.name);
    expect(names.filter((name) => name === JobName.RepositoryPrune)).toHaveLength(1);
    expect(names.filter((name) => name === JobName.RepositorySyncMetrics)).toHaveLength(1);
  });

  it('records a cancelled backup without pruning or syncing metrics', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const jobs = ctx.module.get(JobRepository);

    const { repository } = await repositoryService.createRepository(
      { name: 'Cancelled Repo', worm: false, paths: ['/tmp/cancelled'] },
      ctx.backendId,
    );

    const started = Promise.withResolvers<void>();
    ctx.resticMock.backup.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise((_, reject) => {
          started.resolve();
          const signal = args[5] as AbortSignal;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }) as never,
    );

    const cancelledEvent = waitForEvent(
      ctx.events,
      'RepositoryUpdate',
      (event) =>
        event.type === 'RepositoryUpdate' &&
        event.repositoryId === repository.id &&
        event.repository.metrics?.lastBackupStatus === TaskStatus.Cancelled,
    );

    const { jobId } = await repositoryService.createBackup(repository.id);
    await started.promise;
    await jobs.cancel(jobId);

    await expect(jobs.wait(jobId)).rejects.toThrow('Cancelled by user action');
    await expect(cancelledEvent).resolves.toBeDefined();

    const all = await jobs.getAll(repository.id);
    const names = all.map((job) => job.name);
    expect(names).not.toContain(JobName.RepositoryPrune);
    expect(names).not.toContain(JobName.RepositorySyncMetrics);
  });

  it('lists a repository as never backed up, then running, then finished with its result', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const jobs = ctx.module.get(JobRepository);

    const { repository } = await repositoryService.createRepository(
      { name: 'Live State Repo', worm: false, paths: ['/tmp/live-state'] },
      ctx.backendId,
    );
    const listed = async () =>
      (await repositoryService.getRepositories()).repositories.find(({ id }) => id === repository.id)?.backupState;

    await expect(listed()).resolves.toEqual({ state: 'never', last: undefined });

    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    ctx.resticMock.backup.mockImplementationOnce(() => {
      started.resolve();
      return release.promise as never;
    });

    const first = await repositoryService.createBackup(repository.id);
    await started.promise;

    await expect(listed()).resolves.toMatchObject({
      state: 'running',
      jobId: first.jobId,
      since: expect.any(String),
      last: undefined,
    });

    release.resolve();
    await jobs.wait(first.jobId);

    await expect(listed()).resolves.toMatchObject({
      state: 'complete',
      last: { jobId: first.jobId, status: 'complete' },
    });

    ctx.resticMock.backup.mockRejectedValueOnce(new Error('Simulated backup failure'));
    const second = await repositoryService.createBackup(repository.id);
    await jobs.wait(second.jobId).catch(() => {});

    await expect(listed()).resolves.toMatchObject({
      state: 'failed',
      last: { jobId: second.jobId, status: 'failed' },
    });
  });

  it('reports the start and end of a backup to a metrics-capable backend', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const jobs = ctx.module.get(JobRepository);
    const yuccaBackendId = randomUUID();
    const remoteId = randomUUID();

    jest.spyOn(ResticProxyPool.prototype, 'isAvailable').mockResolvedValue(false);
    (createResticUrl as jest.Mock).mockResolvedValue({ url: 'rest:http://yucca.test/restic' });
    (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Metered'));
    (getRepository as jest.Mock).mockResolvedValue(remoteRepository(remoteId, 'Metered'));
    (submitMetricBackupStart as jest.Mock).mockClear();
    (submitMetricBackupEnd as jest.Mock).mockClear();

    await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
      type: BackendType.Yucca,
      url: 'http://yucca.test',
      accessToken: 'test-token',
    });
    const { repository } = await repositoryService.createRepository(
      { name: 'Metered', worm: false, paths: ['/tmp/metered'] },
      yuccaBackendId,
    );

    try {
      const { jobId } = await repositoryService.createBackup(repository.id);
      await jobs.wait(jobId);
      await waitFor(() => (submitMetricBackupEnd as jest.Mock).mock.calls.length > 0);

      expect(submitMetricBackupStart).toHaveBeenCalledWith(remoteId, expect.anything());
      expect(submitMetricBackupEnd).toHaveBeenCalledWith(
        remoteId,
        { durationMs: expect.any(Number), status: TaskStatus.Complete },
        expect.anything(),
      );
    } finally {
      jest.restoreAllMocks();
      await repositoryService.deleteRepository(repository.id);
      await ctx.db.deleteFrom('futo_backups_backends').where('id', '=', yuccaBackendId).execute();
    }
  });

  it('backs up one schedule to FUTO Backups and to S3 storage, reporting only the FUTO repository', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const yuccaBackendId = randomUUID();
    const s3BackendId = randomUUID();
    const yuccaRemoteId = randomUUID();
    const s3RemoteId = randomUUID();

    jest.spyOn(ResticProxyPool.prototype, 'isAvailable').mockResolvedValue(false);
    (createResticUrl as jest.Mock).mockResolvedValue({ url: 'rest:http://yucca.test/restic' });
    (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(yuccaRemoteId, 'Photos'));
    (getRepository as jest.Mock).mockResolvedValue(remoteRepository(yuccaRemoteId, 'Photos'));
    jest.spyOn(S3Backend.prototype, 'createRepository').mockResolvedValue(remoteRepository(s3RemoteId, 'Photos'));
    jest.spyOn(S3Backend.prototype, 'verifySession').mockResolvedValue();
    (submitMetricBackupStart as jest.Mock).mockClear();
    ctx.resticMock.backup.mockReset();

    await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
      type: BackendType.Yucca,
      url: 'http://yucca.test',
      accessToken: 'test-token',
    });
    await ctx.module.get(BackendRepository).updateBackend(s3BackendId, {
      type: BackendType.S3,
      endpoint: 'https://s3.example.com',
      region: 'eu-central-1',
      bucket: 'photos-backup',
      prefix: 'futo-backups',
      accessKeyId: 'key-id',
      secretAccessKey: 'secret',
    });
    const { repository: futo } = await repositoryService.createRepository(
      { name: 'Photos', worm: false, paths: ['/tmp/photos'] },
      yuccaBackendId,
    );
    const { repository: own } = await repositoryService.createRepository(
      { name: 'Photos', worm: false, paths: ['/tmp/photos'] },
      s3BackendId,
    );
    const { schedule } = await ctx.module.get(ScheduleService).createSchedule({
      name: 'Everywhere',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [futo.id, own.id],
    });
    const finished = waitForEvent(
      ctx.events,
      'ScheduleUpdate',
      (event) =>
        event.type === 'ScheduleUpdate' &&
        event.scheduleId === schedule.id &&
        event.schedule.lastFinished !== undefined,
    );

    try {
      void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();
      await finished;

      expect(ctx.resticMock.backup.mock.calls.map((call) => call[0])).toEqual(
        expect.arrayContaining([
          'rest:http://yucca.test/restic',
          {
            repository: `s3:https://s3.example.com/photos-backup/futo-backups/${s3RemoteId}`,
            environment: {
              AWS_ACCESS_KEY_ID: 'key-id',
              AWS_SECRET_ACCESS_KEY: 'secret',
              AWS_DEFAULT_REGION: 'eu-central-1',
            },
          },
        ]),
      );
      expect(ctx.resticMock.backup).toHaveBeenCalledTimes(2);
      expect((submitMetricBackupStart as jest.Mock).mock.calls.map((call) => call[0])).toEqual([yuccaRemoteId]);
    } finally {
      jest.restoreAllMocks();
      await ctx.module.get(ScheduleService).removeSchedule(schedule.id);
      await repositoryService.deleteRepository(futo.id);
      await repositoryService.deleteRepository(own.id);
      await ctx.db.deleteFrom('futo_backups_backends').where('id', 'in', [yuccaBackendId, s3BackendId]).execute();
    }
  });

  it('still backs up to FUTO Backups when the S3 storage in the same schedule cannot be reached', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const yuccaBackendId = randomUUID();
    const s3BackendId = randomUUID();

    jest.spyOn(ResticProxyPool.prototype, 'isAvailable').mockResolvedValue(false);
    (createResticUrl as jest.Mock).mockResolvedValue({ url: 'rest:http://yucca.test/restic' });
    (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(randomUUID(), 'Photos'));
    jest.spyOn(S3Backend.prototype, 'createRepository').mockResolvedValue(remoteRepository(randomUUID(), 'Photos'));
    ctx.resticMock.backup.mockReset();

    await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
      type: BackendType.Yucca,
      url: 'http://yucca.test',
      accessToken: 'test-token',
    });
    await ctx.module.get(BackendRepository).updateBackend(s3BackendId, {
      type: BackendType.S3,
      endpoint: 'http://127.0.0.1:1',
      region: '',
      bucket: 'photos-backup',
      prefix: 'futo-backups',
      accessKeyId: 'key-id',
      secretAccessKey: 'secret',
    });
    const { repository: own } = await repositoryService.createRepository(
      { name: 'Photos', worm: false, paths: ['/tmp/photos'] },
      s3BackendId,
    );
    const { repository: futo } = await repositoryService.createRepository(
      { name: 'Photos', worm: false, paths: ['/tmp/photos'] },
      yuccaBackendId,
    );
    const { schedule } = await ctx.module.get(ScheduleService).createSchedule({
      name: 'Everywhere',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [own.id, futo.id],
    });
    const finished = waitForEvent(
      ctx.events,
      'ScheduleUpdate',
      (event) =>
        event.type === 'ScheduleUpdate' &&
        event.scheduleId === schedule.id &&
        event.schedule.lastFinished !== undefined,
    );

    try {
      void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();
      await finished;

      const { repositories } = await repositoryService.getRepositories();
      const states = Object.fromEntries(
        repositories
          .filter(({ id }) => id === own.id || id === futo.id)
          .map(({ id, backupState }) => [id === own.id ? 's3' : 'futo', backupState?.last?.status]),
      );
      expect(states).toEqual({ s3: 'failed', futo: 'complete' });
      expect(ctx.resticMock.backup.mock.calls.map((call) => call[0])).toEqual(['rest:http://yucca.test/restic']);
    } finally {
      jest.restoreAllMocks();
      await ctx.module.get(ScheduleService).removeSchedule(schedule.id);
      await repositoryService.deleteRepository(futo.id);
      await repositoryService.deleteRepository(own.id);
      await ctx.db.deleteFrom('futo_backups_backends').where('id', 'in', [yuccaBackendId, s3BackendId]).execute();
    }
  });

  it('syncs the metrics itself when a backup has no retention policy to prune by', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const jobs = ctx.module.get(JobRepository);

    const { repository } = await repositoryService.createRepository(
      { name: 'No Prune Sync Repo', worm: false, paths: ['/tmp/no-prune-sync'], retentionPolicy: null },
      ctx.backendId,
    );

    const { jobId } = await repositoryService.createBackup(repository.id);
    await jobs.wait(jobId);

    const all = await jobs.getAll(repository.id);
    const names = all.map((job) => job.name);
    expect(names).not.toContain(JobName.RepositoryPrune);
    expect(names.filter((name) => name === JobName.RepositorySyncMetrics)).toHaveLength(1);
  });

  it('shows offline status when backend errors', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const backendRepository = ctx.module.get(BackendRepository);

    const { repository } = await repositoryService.createRepository(
      { name: 'Offline Test', worm: false },
      ctx.backendId,
    );

    await backendRepository.updateBackend(ctx.backendId, {
      type: 'local' as any,
      path: '/nonexistent/broken/path',
    });

    const { repositories } = await repositoryService.getRepositories();
    const offlineRepo = repositories.find((repo) => repo.id === repository.id);

    expect(offlineRepo).toBeDefined();
    expect(offlineRepo?.backends?.primary.online).toBe(false);
    expect(offlineRepo?.name).toBe('Offline Test');

    await backendRepository.updateBackend(ctx.backendId, {
      type: 'local' as any,
      path: ctx.backendPath,
    });
  });

  describe('deleted from FUTO Backups', () => {
    const notFound = () => Object.assign(new Error('Error: 404'), { status: 404 });
    let yuccaBackendId: string;
    let remoteId: string;
    let repositoryId: string;

    beforeEach(async () => {
      yuccaBackendId = randomUUID();
      remoteId = randomUUID();

      await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
        type: BackendType.Yucca,
        url: 'http://yucca.test',
        accessToken: 'test-token',
      });
      (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Deleted'));
      const { repository } = await ctx.module
        .get(RepositoryService)
        .createRepository({ name: 'Deleted', worm: false }, yuccaBackendId);
      repositoryId = repository.id;
    });

    afterEach(async () => {
      await ctx.module.get(RepositoryService).deleteRepository(repositoryId);
      await ctx.db.deleteFrom('futo_backups_backends').where('id', '=', yuccaBackendId).execute();
    });

    const isKnownLocally = async () => Boolean(await ctx.module.get(RepositoryRepository).get(repositoryId));

    it('lists the leftover repository under its cached name and offline', async () => {
      (getRepositories as jest.Mock).mockResolvedValueOnce({ repositories: [] });

      const { repositories } = await ctx.module.get(RepositoryService).getRepositories();
      expect(repositories.find(({ id }) => id === repositoryId)).toMatchObject({
        name: 'Deleted',
        backends: { primary: { online: false } },
      });
    });

    it('reports the repository as gone when creating a ticket', async () => {
      (createTicket as jest.Mock).mockRejectedValueOnce(notFound());

      await expect(
        ctx.module.get(AuthService).createTicket({ action: TicketAction.DeleteRepository, repositoryId }),
      ).rejects.toBeInstanceOf(GoneException);
      expect(await isKnownLocally()).toBe(true);
    });

    it('reports a repository unknown locally as not found when creating a ticket', async () => {
      (createTicket as jest.Mock).mockClear();

      await expect(
        ctx.module.get(AuthService).createTicket({ action: TicketAction.DeleteRepository, repositoryId: randomUUID() }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(createTicket).not.toHaveBeenCalled();
    });

    it('passes other backend failures through when creating a ticket', async () => {
      const failure = Object.assign(new Error('Error: 500'), { status: 500 });
      (createTicket as jest.Mock).mockRejectedValueOnce(failure);

      await expect(
        ctx.module.get(AuthService).createTicket({ action: TicketAction.DeleteRepository, repositoryId }),
      ).rejects.toBe(failure);
    });

    it('removes the repository once it has been deleted remotely', async () => {
      (getRepository as jest.Mock).mockRejectedValueOnce(notFound());

      await expect(ctx.module.get(RepositoryService).syncDeletion(repositoryId)).resolves.toEqual({ deleted: true });
      expect(getRepository).toHaveBeenCalledWith(remoteId, expect.anything());
      expect(await isKnownLocally()).toBe(false);
    });

    it('keeps the repository while it still exists remotely', async () => {
      (getRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Deleted'));

      await expect(ctx.module.get(RepositoryService).syncDeletion(repositoryId)).resolves.toEqual({ deleted: false });
      expect(await isKnownLocally()).toBe(true);
    });

    it('keeps the repository when the backend fails', async () => {
      (getRepository as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('Error: 500'), { status: 500 }));

      await expect(ctx.module.get(RepositoryService).syncDeletion(repositoryId)).rejects.toThrow('Error: 500');
      expect(await isKnownLocally()).toBe(true);
    });
  });

  it('lists remote-only repositories not in local database', async () => {
    const repositoryService = ctx.module.get(RepositoryService);

    const remoteOnlyId = randomUUID();
    await mkdir(`${ctx.backendPath}/${remoteOnlyId}`, { recursive: true });

    const { repositories } = await repositoryService.getRepositories();
    const remoteOnly = repositories.find((repo) => repo.id === remoteOnlyId);

    expect(remoteOnly).toBeDefined();
    expect(remoteOnly?.name).toBe('Unknown');
    expect(remoteOnly?.backends?.primary.online).toBe(true);
  });

  it('lists a local repository under the name it was created with', async () => {
    const repositoryService = ctx.module.get(RepositoryService);

    const { repository } = await repositoryService.createRepository({ name: 'Immich', worm: false }, ctx.backendId);

    const { repositories } = await repositoryService.getRepositories();

    expect(repositories.find((repo) => repo.id === repository.id)?.name).toBe('Immich');
  });

  describe('after a fresh install pointed at an existing local backend', () => {
    const createRepositoryFromPreviousInstall = async (name: string) => {
      const { repository } = await new LocalBackend({
        type: BackendType.Local,
        path: ctx.backendPath,
      }).createRepository({ name, worm: false });
      return repository.id;
    };

    it('offers the repository for restore under its stored name', async () => {
      const remoteId = await createRepositoryFromPreviousInstall('Immich');

      const { repositories } = await ctx.module.get(RepositoryService).inspectRepositories(ctx.backendId);

      expect(repositories.find((repo) => repo.id === remoteId)).toEqual(
        expect.objectContaining({ name: 'Immich', snapshots: [] }),
      );
    });

    it('keeps the stored name when importing the repository', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createRepositoryFromPreviousInstall('Immich');

      const { repository } = await repositoryService.importRepository(remoteId, ctx.backendId, {});
      const { repositories } = await repositoryService.getRepositories();

      expect(repository.name).toBe('Immich');
      expect(await ctx.module.get(RepositoryRepository).get(repository.id)).toMatchObject({
        name: 'Immich',
        password: null,
      });
      expect(repositories.find((repo) => repo.id === repository.id)?.name).toBe('Immich');
    });
  });

  describe('restore-only repositories', () => {
    const importRestoreOnly = async () => {
      const { repository: remote } = await new LocalBackend({
        type: BackendType.Local,
        path: ctx.backendPath,
      }).createRepository({ name: 'Old server', worm: false });

      const { repository } = await ctx.module
        .get(RepositoryService)
        .importRepository(remote.id, ctx.backendId, { restoreOnly: true });
      await ctx.module.get(RepositoryService).updateRepository(repository.id, { paths: ['/tmp/restore-only'] });
      return repository;
    };

    it('imports a repository as restore-only', async () => {
      const repository = await importRestoreOnly();

      expect(repository.configuration?.restoreOnly).toBe(true);
      const { repositories } = await ctx.module.get(RepositoryService).getRepositories();
      expect(repositories.find(({ id }) => id === repository.id)?.configuration?.restoreOnly).toBe(true);
    });

    it('refuses to back up, prune or forget snapshots', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const repository = await importRestoreOnly();

      await expect(repositoryService.createBackup(repository.id)).rejects.toThrow(RestoreOnlyRepositoryError);
      await expect(repositoryService.pruneRepository(repository.id)).rejects.toThrow(RestoreOnlyRepositoryError);
      await expect(repositoryService.forgetSnapshot(repository.id, 'snapshot')).rejects.toThrow(
        RestoreOnlyRepositoryError,
      );
    });

    it('restores into a chosen folder but not in place', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const repository = await importRestoreOnly();

      await expect(repositoryService.restoreSnapshot(repository.id, 'snapshot', {})).rejects.toThrow(
        'Choose a folder to restore a restore-only repository into',
      );
      await expect(
        repositoryService.restoreSnapshot(repository.id, 'snapshot', { target: '/tmp/restored' }),
      ).resolves.toEqual({ jobId: expect.any(String) });
    });

    it('still lets Immich restore in place', async () => {
      const repository = await importRestoreOnly();

      await expect(
        ctx.module.get(RepositoryService).restoreSnapshotInPlace(repository.id, 'snapshot'),
      ).resolves.toEqual({ jobId: expect.any(String) });
    });

    it('backs up again once it is no longer restore-only', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const repository = await importRestoreOnly();

      const { repository: updated } = await repositoryService.updateRepository(repository.id, { restoreOnly: false });

      expect(updated.configuration?.restoreOnly).toBe(false);
      await expect(repositoryService.createBackup(repository.id)).resolves.toEqual({ jobId: expect.any(String) });
    });

    it('becomes writable once it moves to a new backend', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const repository = await importRestoreOnly();

      const { repository: moved } = await repositoryService.reconfigureRepositoryPrimaryBackend(repository.id, {
        backendId: ctx.backendId,
      });

      expect(moved.configuration?.restoreOnly).toBe(false);
    });
  });

  describe('importing a repository created elsewhere', () => {
    const otherRecoveryKey = 'ab'.repeat(32);

    const createForeignRepository = async () => {
      const { repository } = await new LocalBackend({
        type: BackendType.Local,
        path: ctx.backendPath,
      }).createRepository({ name: 'Other machine', worm: false });
      return repository.id;
    };

    const passwordsTried = () =>
      ctx.resticMock.keyList.mock.calls.map(([, key]) =>
        typeof key === 'string' ? key : Buffer.from(key).toString('hex'),
      );

    beforeEach(() => {
      ctx.resticMock.keyList.mockReset();
      ctx.resticMock.keyList.mockResolvedValue([{ id: 'key-1', current: true }]);
    });

    it('opens it with the recovery key of the instance that created it and keeps using that key', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createForeignRepository();
      const expected = toResticPassword(
        await ctx.module.get(ConfigRepository).deriveEncryptionKey(`repository-${remoteId}`, otherRecoveryKey),
      );

      const { repository } = await repositoryService.importRepository(remoteId, ctx.backendId, {
        key: otherRecoveryKey.toUpperCase().match(/.{4}/g)!.join(' '),
      });

      expect(passwordsTried()).toEqual([expected]);
      expect(await ctx.module.get(RepositoryRepository).get(repository.id)).toMatchObject({ password: expected });
      await expect(repositoryService.getResticParameters(repository.id)).resolves.toMatchObject({ key: expected });
    });

    it('refuses to add the same backup twice', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createForeignRepository();
      await repositoryService.importRepository(remoteId, ctx.backendId, { key: otherRecoveryKey });

      await expect(
        repositoryService.importRepository(remoteId, ctx.backendId, { key: otherRecoveryKey }),
      ).rejects.toThrow('This backup is already added.');
    });

    it('falls back to the key as a restic password', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createForeignRepository();
      ctx.resticMock.keyList.mockRejectedValueOnce(new ResticWrongPasswordError('wrong password'));

      const { repository } = await repositoryService.importRepository(remoteId, ctx.backendId, {
        key: otherRecoveryKey,
      });

      expect(passwordsTried()).toHaveLength(2);
      expect(passwordsTried()[1]).toBe(otherRecoveryKey);
      await expect(repositoryService.getResticParameters(repository.id)).resolves.toMatchObject({
        key: otherRecoveryKey,
      });
    });

    it('uses a key that is not a recovery key as the restic password directly', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createForeignRepository();

      const { repository } = await repositoryService.importRepository(remoteId, ctx.backendId, {
        key: 'correct horse battery staple',
      });

      expect(passwordsTried()).toEqual(['correct horse battery staple']);
      await expect(repositoryService.getResticParameters(repository.id)).resolves.toMatchObject({
        key: 'correct horse battery staple',
      });
    });

    it('rejects a key that does not open the repository without importing it', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createForeignRepository();
      ctx.resticMock.keyList.mockRejectedValue(new ResticWrongPasswordError('wrong password'));

      await expect(
        repositoryService.importRepository(remoteId, ctx.backendId, { key: 'not the password' }),
      ).rejects.toThrow(BadRequestException);

      const repositories = await ctx.module.get(RepositoryRepository).getAll();
      expect(repositories.some((repository) => repository.remoteId === remoteId)).toBe(false);
    });

    it('reports a failure other than a wrong password instead of rejecting the key', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createForeignRepository();
      ctx.resticMock.keyList.mockRejectedValue(new ResticNotFoundError());

      await expect(
        repositoryService.importRepository(remoteId, ctx.backendId, { key: otherRecoveryKey }),
      ).rejects.toThrow(ResticNotFoundError);
      expect(passwordsTried()).toHaveLength(1);
    });

    it.each([
      ['wrong-key', new ResticWrongPasswordError('wrong password')],
      ['not-a-repository', new ResticRepositoryDoesNotExistError('repository does not exist')],
      ['unknown', new ResticNotFoundError()],
    ])('reports why the import check cannot read it as %s', async (reason, error) => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createForeignRepository();
      ctx.resticMock.snapshots.mockRejectedValueOnce(error);

      await expect(repositoryService.checkImportRepository(remoteId, ctx.backendId)).resolves.toEqual({
        readable: false,
        reason,
      });
    });

    it('forgets the key once the repository moves to a new backend', async () => {
      const repositoryService = ctx.module.get(RepositoryService);
      const remoteId = await createForeignRepository();
      const { repository } = await repositoryService.importRepository(remoteId, ctx.backendId, {
        key: 'correct horse battery staple',
      });

      await repositoryService.reconfigureRepositoryPrimaryBackend(repository.id, { backendId: ctx.backendId });

      expect(await ctx.module.get(RepositoryRepository).get(repository.id)).toMatchObject({ password: null });
    });
  });
});

const remoteRepository = (id: string, name: string, connectionType = 'restic') => ({
  repository: {
    id,
    name,
    worm: false,
    siteCode: null,
    storageClusterCode: null,
    connectionId: '',
    connectionType,
    metrics: { sizeBytes: 0 },
  },
});

describe('Primary backend reconfiguration', () => {
  beforeEach(() => {
    ctx.resticMock.init.mockReset();
    jest.spyOn(ResticProxyPool.prototype, 'isAvailable').mockResolvedValue(false);
    (createResticUrl as jest.Mock).mockResolvedValue({ url: 'rest:http://yucca.test/restic' });
    (getRepositories as jest.Mock).mockResolvedValue({ repositories: [] });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    ctx.module.get(ModuleConfigRepository).update({ immichIntegration: undefined, externalBaseUrl: undefined });
    (getRepositories as jest.Mock).mockReset();
  });

  it('keeps the repository name when moving to another backend', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const yuccaBackendId = randomUUID();
    await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
      type: BackendType.Yucca,
      url: 'http://yucca.test',
      accessToken: 'test-token',
    });

    const remoteId = randomUUID();
    (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Family Photos'));
    (getRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Family Photos'));
    const { repository } = await repositoryService.createRepository(
      { name: 'Family Photos', worm: false },
      yuccaBackendId,
    );
    await ctx.module.get(RepositoryRepository).update(repository.id, { name: 'Stale cache' });

    const { repository: moved } = await repositoryService.reconfigureRepositoryPrimaryBackend(repository.id, {
      backendId: ctx.backendId,
    });

    expect(getRepository).toHaveBeenCalledWith(remoteId, expect.any(Object));
    expect(moved).toEqual(expect.objectContaining({ id: repository.id, name: 'Family Photos' }));
  });

  it('keeps the name of a local repository when moving to another backend', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    ctx.module.get(ModuleConfigRepository).update({
      immichIntegration: {
        dataPath: '/data/immich',
        dataFolders: ['upload'],
        libraries: [],
        hooks: newImmichHooksMock(),
      },
      externalBaseUrl: 'https://photos.example',
    });

    const { repository } = await repositoryService.createRepository({ name: 'Local Only', worm: false }, ctx.backendId);

    const { repository: moved } = await repositoryService.reconfigureRepositoryPrimaryBackend(repository.id, {
      backendId: ctx.backendId,
    });

    expect(moved.name).toBe('Local Only');
  });

  it('defaults to Immich when the previous name cannot be read', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    ctx.module.get(ModuleConfigRepository).update({
      immichIntegration: {
        dataPath: '/data/immich',
        dataFolders: ['upload'],
        libraries: [],
        hooks: newImmichHooksMock(),
      },
      externalBaseUrl: 'https://my.immich.app',
    });

    const yuccaBackendId = randomUUID();
    await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
      type: BackendType.Yucca,
      url: 'http://yucca.test',
      accessToken: 'test-token',
    });

    (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(randomUUID(), 'Immich'));
    (getRepository as jest.Mock).mockRejectedValueOnce(new Error('Backend is offline'));
    const { repository } = await repositoryService.createRepository({ name: 'Immich', worm: false }, yuccaBackendId);
    await ctx.module.get(RepositoryRepository).update(repository.id, { name: null });

    const { repository: connected } = await repositoryService.reconfigureRepositoryPrimaryBackend(repository.id, {
      backendId: ctx.backendId,
    });

    expect(connected.name).toBe('Immich');
    const { repositories } = await repositoryService.getRepositories();
    expect(repositories.find((entry) => entry.id === repository.id)?.name).toBe('Immich');
  });

  it('names the repository as restored when the old backend cannot report its name', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const yuccaBackendId = randomUUID();
    await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
      type: BackendType.Yucca,
      url: 'http://yucca.test',
      accessToken: 'test-token',
    });

    (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(randomUUID(), 'Unreachable'));
    (getRepository as jest.Mock).mockRejectedValueOnce(new Error('Backend is offline'));
    const { repository } = await repositoryService.createRepository(
      { name: 'Unreachable', worm: false },
      yuccaBackendId,
    );
    await ctx.module.get(RepositoryRepository).update(repository.id, { name: null });

    const { repository: moved } = await repositoryService.reconfigureRepositoryPrimaryBackend(repository.id, {
      backendId: ctx.backendId,
    });

    expect(moved.name).toBe('Restored Repository');
  });

  it.each(['created', 'renamed', 'failed rename'])(
    'preserves the cached remote name while offline (%s)',
    async (state) => {
      const repositoryService = ctx.module.get(RepositoryService);
      const yuccaBackendId = randomUUID();
      await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
        type: BackendType.Yucca,
        url: 'http://yucca.test',
        accessToken: 'test-token',
      });

      const remoteId = randomUUID();
      (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Family Photos'));
      const { repository } = await repositoryService.createRepository(
        { name: 'Family Photos', worm: false },
        yuccaBackendId,
      );
      const name = state === 'renamed' ? 'Holiday Photos' : 'Family Photos';
      if (state === 'renamed') {
        (updateRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, name));
        await repositoryService.updateRepository(repository.id, { name });
      }

      if (state === 'failed rename') {
        (updateRepository as jest.Mock).mockRejectedValueOnce(new Error('Backend is offline'));
        await expect(repositoryService.updateRepository(repository.id, { name: 'Unsaved name' })).rejects.toThrow(
          'Backend is offline',
        );
      }

      const { repositories } = await repositoryService.getRepositories();
      expect(repositories.find((entry) => entry.id === repository.id)).toMatchObject({
        name,
        backends: { primary: { online: false } },
      });

      (getRepository as jest.Mock).mockRejectedValueOnce(new Error('Backend is offline'));
      const { repository: moved } = await repositoryService.reconfigureRepositoryPrimaryBackend(repository.id, {
        backendId: ctx.backendId,
      });
      expect(moved.name).toBe(name);
      expect(await ctx.module.get(RepositoryRepository).get(repository.id)).toMatchObject({ name });
    },
  );

  it('refreshes an existing repository name from the backend and retains it while offline', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const yuccaBackendId = randomUUID();
    await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
      type: BackendType.Yucca,
      url: 'http://yucca.test',
      accessToken: 'test-token',
    });

    const remoteId = randomUUID();
    (createRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Family Photos'));
    const { repository } = await repositoryService.createRepository(
      { name: 'Family Photos', worm: false },
      yuccaBackendId,
    );
    await ctx.module.get(RepositoryRepository).update(repository.id, { name: null });
    (getRepositories as jest.Mock).mockResolvedValue({
      repositories: [remoteRepository(remoteId, 'Renamed remotely').repository],
    });
    await repositoryService.getRepositories();

    (getRepositories as jest.Mock).mockResolvedValue({ repositories: [] });
    const { repositories } = await repositoryService.getRepositories();
    expect(repositories.find((entry) => entry.id === repository.id)).toMatchObject({
      name: 'Renamed remotely',
      backends: { primary: { online: false } },
    });
  });

  it('rejects an unknown repository before creating anything on the new backend', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const entriesBefore = await readdir(ctx.backendPath);

    await expect(
      repositoryService.reconfigureRepositoryPrimaryBackend(randomUUID(), { backendId: ctx.backendId }),
    ).rejects.toThrow('Repository not found locally');

    await expect(readdir(ctx.backendPath)).resolves.toEqual(entriesBefore);
    expect(ctx.resticMock.init).not.toHaveBeenCalled();
  });
});

describe('Importing inside Immich', () => {
  let yuccaBackendId: string;

  beforeEach(async () => {
    jest.spyOn(ResticProxyPool.prototype, 'isAvailable').mockResolvedValue(false);
    (createResticUrl as jest.Mock).mockResolvedValue({ url: 'rest:http://yucca.test/restic' });
    ctx.module.get(ModuleConfigRepository).update({
      immichIntegration: {
        dataPath: '/data/immich',
        dataFolders: ['upload'],
        libraries: [],
        hooks: newImmichHooksMock(),
      },
    });
    yuccaBackendId = randomUUID();
    await ctx.module.get(BackendRepository).updateBackend(yuccaBackendId, {
      type: BackendType.Yucca,
      url: 'http://yucca.test',
      accessToken: 'test-token',
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    ctx.module.get(ModuleConfigRepository).update({ immichIntegration: undefined });
    (getRepositories as jest.Mock).mockReset();
    await ctx.db.deleteFrom('futo_backups_repositories').where('backendId', '=', yuccaBackendId).execute();
    await ctx.db.deleteFrom('futo_backups_backends').where('id', '=', yuccaBackendId).execute();
  });

  it('refuses a FUTO Backups repository of another type', async () => {
    const remoteId = randomUUID();
    (getRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Laptop', 'restic'));

    await expect(ctx.module.get(RepositoryService).importRepository(remoteId, yuccaBackendId, {})).rejects.toThrow(
      'Immich can only import Immich backups',
    );

    const repositories = await ctx.module.get(RepositoryRepository).getAll();
    expect(repositories.some((repository) => repository.remoteId === remoteId)).toBe(false);
  });

  it('imports a FUTO Backups repository of Immich', async () => {
    const remoteId = randomUUID();
    (getRepository as jest.Mock).mockResolvedValueOnce(remoteRepository(remoteId, 'Immich', 'immich'));

    const { repository } = await ctx.module.get(RepositoryService).importRepository(remoteId, yuccaBackendId, {});

    expect(repository.name).toBe('Immich');
  });

  it('only offers FUTO Backups repositories of Immich for import', async () => {
    const immichId = randomUUID();
    (getRepositories as jest.Mock).mockResolvedValue({
      repositories: [
        remoteRepository(randomUUID(), 'Laptop', 'restic').repository,
        remoteRepository(immichId, 'Immich', 'immich').repository,
      ],
    });

    const { repositories } = await ctx.module.get(RepositoryService).inspectRepositories(yuccaBackendId);

    expect(repositories.map(({ id }) => id)).toEqual([immichId]);
  });

  it('still imports from a local disk, where repositories have no type', async () => {
    const { repository: remote } = await new LocalBackend({
      type: BackendType.Local,
      path: ctx.backendPath,
    }).createRepository({ name: 'Disk', worm: false });

    const { repository } = await ctx.module.get(RepositoryService).importRepository(remote.id, ctx.backendId, {});

    expect(repository.name).toBe('Disk');
  });
});
