import { jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../src/const.js';
import { BackendType, JobName, JobStatus } from '../src/enum.js';
import { BackendRepository } from '../src/repositories/backend.repository.js';
import { JobRepository } from '../src/repositories/job.repository.js';
import { ModuleConfigRepository } from '../src/repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../src/repositories/repository.repository.js';
import { RepositoryIntegrationImmichRepository } from '../src/repositories/repositoryIntegrationImmich.repository.js';
import { ScheduleRepository } from '../src/repositories/schedule.repository.js';
import { BackendService } from '../src/services/backend.service.js';
import { IntegrationsService } from '../src/services/integrations.service.js';
import { RepositoryService } from '../src/services/repository.service.js';
import { ScheduleService } from '../src/services/schedule.service.js';
import { newImmichHooksMock } from './mocks.js';
import { createTestingModule, TestContext, waitForEvent } from './testUtils.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestingModule();
}, 15_000);

afterAll(async () => {
  await ctx.app.close();
});

const createLocalBackend = async () => {
  const id = randomUUID();
  const path = await mkdtemp(join(tmpdir(), 'yucca-backend-delete-'));
  await ctx.module.get(BackendRepository).updateBackend(id, { type: BackendType.Local, path });
  return { id, path };
};

const createRepository = async (backendId: string, name: string) => {
  const { repository } = await ctx.module
    .get(RepositoryService)
    .createRepository({ name, worm: false, paths: ['/tmp/test'] }, backendId);
  return repository;
};

const createSchedule = async (name: string, repositories: string[]) => {
  const { schedule } = await ctx.module
    .get(ScheduleService)
    .createSchedule({ name, paused: true, cron: '0 0 1 1 *', repositories });
  return schedule;
};

describe('Backend', () => {
  it('reports online for a healthy local backend', async () => {
    const backendService = ctx.module.get(BackendService);

    const { backends } = await backendService.getBackends();
    const backend = backends.find((backend) => backend.id === ctx.backendId);

    expect(backend).toEqual(
      expect.objectContaining({
        id: ctx.backendId,
        type: 'local',
        isOnline: true,
      }),
    );
  });

  it('lists multiple backends', async () => {
    const backendService = ctx.module.get(BackendService);
    const backendRepository = ctx.module.get(BackendRepository);
    const secondBackendId = randomUUID();

    await backendRepository.updateBackend(secondBackendId, {
      type: 'local' as any,
      path: ctx.backendPath,
    });

    const { backends } = await backendService.getBackends();

    expect(backends.length).toBeGreaterThanOrEqual(2);
    expect(backends.find((backend) => backend.id === ctx.backendId)).toBeDefined();
    expect(backends.find((backend) => backend.id === secondBackendId)).toBeDefined();
  });
});

describe('Backend deletion', () => {
  it('lists the repositories and schedules a backend is used by', async () => {
    const backend = await createLocalBackend();
    const repository = await createRepository(backend.id, 'Referenced');
    const schedule = await createSchedule('Nightly', [repository.id]);

    await expect(ctx.module.get(BackendService).getBackendReferences(backend.id)).resolves.toEqual({
      repositories: [{ id: repository.id, name: 'Referenced' }],
      schedules: [{ id: schedule.id, name: 'Nightly' }],
      immichIntegration: false,
      canDeleteData: true,
    });
  });

  it('refuses to delete a backend still referenced by a backup schedule', async () => {
    const backend = await createLocalBackend();
    const repository = await createRepository(backend.id, 'Scheduled');
    await createSchedule('Weekly', [repository.id]);

    await expect(
      ctx.module.get(BackendService).deleteBackend(backend.id, { deleteData: false, detachSchedules: false }),
    ).rejects.toThrow(new ConflictException('Backend is used by backup schedules "Weekly"; detach them first'));

    await expect(ctx.module.get(BackendRepository).getBackend(backend.id)).resolves.toBeDefined();
    await expect(ctx.module.get(RepositoryRepository).get(repository.id)).resolves.toBeDefined();
  });

  it('detaches schedules when asked and keeps the repository data', async () => {
    const backend = await createLocalBackend();
    const repository = await createRepository(backend.id, 'Detached');
    const other = await createRepository(ctx.backendId, 'Stays scheduled');
    const schedule = await createSchedule('Mixed', [repository.id, other.id]);
    const stored = await readdir(backend.path);
    expect(stored).toHaveLength(1);
    const deleted = waitForEvent(ctx.events, 'BackendDelete');

    await ctx.module.get(BackendService).deleteBackend(backend.id, { deleteData: false, detachSchedules: true });

    await expect(deleted).resolves.toEqual({ type: 'BackendDelete', backendId: backend.id });
    await expect(ctx.module.get(BackendRepository).getBackend(backend.id)).resolves.toBeUndefined();
    await expect(ctx.module.get(RepositoryRepository).get(repository.id)).resolves.toBeUndefined();
    await expect(ctx.module.get(ScheduleRepository).getRepositoryIds(schedule.id)).resolves.toEqual([other.id]);
    await expect(readdir(backend.path)).resolves.toEqual(stored);
  });

  it('keeps the order of the backups left in a schedule it detaches from', async () => {
    const backend = await createLocalBackend();
    const first = await createRepository(ctx.backendId, 'First');
    const detached = await createRepository(backend.id, 'Detached in order');
    const second = await createRepository(ctx.backendId, 'Second');
    const schedule = await createSchedule('Ordered', [first.id, detached.id]);
    await ctx.module
      .get(ScheduleService)
      .applyScheduleUpdate(schedule.id, { repositories: [detached.id, second.id, first.id] });

    await ctx.module.get(BackendService).deleteBackend(backend.id, { deleteData: false, detachSchedules: true });

    await expect(ctx.module.get(ScheduleRepository).get(schedule.id)).resolves.toEqual(
      expect.objectContaining({ repositories: [second.id, first.id] }),
    );
  });

  it('refuses to delete a backend while a restore from it is in progress', async () => {
    const backend = await createLocalBackend();
    const { id: jobId } = await ctx.db
      .insertInto('futo_backups_jobs')
      .values({
        name: JobName.RepositoryRestoreFromPoint,
        repositoryId: randomUUID(),
        data: { repositoryId: randomUUID(), snapshotId: 'snapshot-1', backendId: backend.id, options: {} } as never,
        status: JobStatus.Running,
        logFilePath: `logs/jobs/${randomUUID()}.jsonl`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await expect(
      ctx.module.get(BackendService).deleteBackend(backend.id, { deleteData: true, detachSchedules: false }),
    ).rejects.toThrow(new ConflictException('A restore from this backend is in progress; wait for it to finish'));
    await expect(ctx.module.get(BackendRepository).getBackend(backend.id)).resolves.toBeDefined();

    await ctx.db.updateTable('futo_backups_jobs').set({ status: JobStatus.Complete }).where('id', '=', jobId).execute();
  });

  it('deletes the repository data on the backend when asked', async () => {
    const backend = await createLocalBackend();
    const repository = await createRepository(backend.id, 'Wiped');

    await expect(readdir(backend.path)).resolves.toHaveLength(1);

    await ctx.module.get(BackendService).deleteBackend(backend.id, { deleteData: true, detachSchedules: false });

    await expect(readdir(backend.path)).resolves.toEqual([]);
    await expect(ctx.module.get(RepositoryRepository).get(repository.id)).resolves.toBeUndefined();
  });

  it('refuses to delete a backend the Immich integration backs up to', async () => {
    const backend = await createLocalBackend();
    const repository = await createRepository(backend.id, 'Immich');
    const schedule = await createSchedule('Immich', [repository.id]);
    const immich = ctx.module.get(RepositoryIntegrationImmichRepository);
    await immich.upsert(repository.id, schedule.id, { dataFolders: [], backupConfiguration: false, libraries: [] });

    await expect(
      ctx.module.get(BackendService).deleteBackend(backend.id, { deleteData: false, detachSchedules: true }),
    ).rejects.toThrow(ConflictException);
    await expect(ctx.module.get(BackendRepository).getBackend(backend.id)).resolves.toBeDefined();

    await immich.delete();
  });

  it('turns off the Immich integration when asked, removes its schedule and keeps the repository data', async () => {
    const backend = await createLocalBackend();
    const repository = await createRepository(backend.id, 'Immich');
    const schedule = await createSchedule('Immich', [repository.id]);
    const immich = ctx.module.get(RepositoryIntegrationImmichRepository);
    await immich.upsert(repository.id, schedule.id, { dataFolders: [], backupConfiguration: false, libraries: [] });
    const stored = await readdir(backend.path);
    await expect(ctx.module.get(BackendService).getBackendReferences(backend.id)).resolves.toMatchObject({
      schedules: [],
      immichIntegration: true,
    });
    const updated = waitForEvent(ctx.events, 'IntegrationUpdate');

    await ctx.module
      .get(BackendService)
      .deleteBackend(backend.id, { deleteData: false, detachSchedules: false, detachImmichIntegration: true });

    await expect(updated).resolves.toMatchObject({
      type: 'IntegrationUpdate',
      integrations: { immichIntegration: undefined },
    });
    await expect(immich.get()).resolves.toBeUndefined();
    await expect(ctx.module.get(ScheduleRepository).get(schedule.id)).resolves.toBeUndefined();
    await expect(ctx.module.get(BackendRepository).getBackend(backend.id)).resolves.toBeUndefined();
    await expect(ctx.module.get(RepositoryRepository).get(repository.id)).resolves.toBeUndefined();
    await expect(readdir(backend.path)).resolves.toEqual(stored);
  });

  it('refuses to reconfigure the Immich integration while unlinking the backend it backs up to', async () => {
    const backend = await createLocalBackend();
    const repository = await createRepository(backend.id, 'Immich');
    const replacement = await createRepository(ctx.backendId, 'Replacement');
    const schedule = await createSchedule('Immich', [repository.id]);
    const immich = ctx.module.get(RepositoryIntegrationImmichRepository);
    await immich.upsert(repository.id, schedule.id, { dataFolders: [], backupConfiguration: false, libraries: [] });
    const moduleConfig = ctx.module.get(ModuleConfigRepository);
    moduleConfig.update({
      immichIntegration: { dataPath: '/data/immich', dataFolders: [], libraries: [], hooks: newImmichHooksMock() },
    });
    const jobs = ctx.module.get(JobRepository);
    const collected = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<boolean>();
    const restoring = jest.spyOn(jobs, 'isRestoringFromBackend').mockImplementationOnce(() => {
      collected.resolve();
      return resume.promise;
    });

    const unlinking = ctx.module
      .get(BackendService)
      .deleteBackend(backend.id, { deleteData: false, detachSchedules: false, detachImmichIntegration: true });
    await collected.promise;

    await expect(
      ctx.module.get(IntegrationsService).configureImmichIntegration({
        repositoryId: replacement.id,
        name: 'Replacement',
        worm: false,
        cron: '0 2 * * *',
        dataFolders: [],
        backupConfiguration: false,
        libraries: [],
      }),
    ).rejects.toThrow(InternalServerErrorException);
    resume.resolve(false);
    await unlinking;

    await expect(immich.get()).resolves.toBeUndefined();
    restoring.mockRestore();
    moduleConfig.update({ immichIntegration: undefined });
  });

  it('still asks to detach other schedules when turning off the Immich integration', async () => {
    const backend = await createLocalBackend();
    const repository = await createRepository(backend.id, 'Immich');
    const schedule = await createSchedule('Immich', [repository.id]);
    await createSchedule('Extra', [repository.id]);
    const immich = ctx.module.get(RepositoryIntegrationImmichRepository);
    await immich.upsert(repository.id, schedule.id, { dataFolders: [], backupConfiguration: false, libraries: [] });

    await expect(
      ctx.module
        .get(BackendService)
        .deleteBackend(backend.id, { deleteData: false, detachSchedules: false, detachImmichIntegration: true }),
    ).rejects.toThrow(new ConflictException('Backend is used by backup schedules "Extra"; detach them first'));
    await expect(immich.get()).resolves.toBeDefined();

    await immich.delete();
  });

  it('unlinks the FUTO Backups account and forgets its repositories, even when logout fails', async () => {
    await ctx.module.get(BackendRepository).updateBackend(REPOSITORY_DEFAULT_CLOUD_UUID, {
      type: BackendType.Yucca,
      url: 'http://127.0.0.1:1',
      accessToken: 'token',
    });
    const repository = await ctx.module
      .get(RepositoryRepository)
      .create({ remoteId: randomUUID(), name: 'Cloud', backendId: REPOSITORY_DEFAULT_CLOUD_UUID });
    const deleted = waitForEvent(ctx.events, 'BackendDelete');

    await ctx.module.get(BackendService).deleteBackend(REPOSITORY_DEFAULT_CLOUD_UUID, {
      deleteData: false,
      detachSchedules: false,
    });

    await expect(deleted).resolves.toEqual({ type: 'BackendDelete', backendId: REPOSITORY_DEFAULT_CLOUD_UUID });
    await expect(ctx.module.get(BackendRepository).getBackend(REPOSITORY_DEFAULT_CLOUD_UUID)).resolves.toBeUndefined();
    await expect(ctx.module.get(RepositoryRepository).get(repository.id)).resolves.toBeUndefined();
  });

  it('refuses to unlink the FUTO Backups account with an API key', async () => {
    await ctx.module.get(BackendRepository).updateBackend(REPOSITORY_DEFAULT_CLOUD_UUID, {
      type: BackendType.Yucca,
      url: 'http://127.0.0.1:1',
      accessToken: 'token',
    });

    await expect(
      ctx.module
        .get(BackendService)
        .deleteBackend(
          REPOSITORY_DEFAULT_CLOUD_UUID,
          { deleteData: false, detachSchedules: false },
          { userId: 'owner', apiKeyId: 'key' },
        ),
    ).rejects.toThrow(ForbiddenException);
    await expect(ctx.module.get(BackendRepository).getBackend(REPOSITORY_DEFAULT_CLOUD_UUID)).resolves.toBeDefined();

    await ctx.module.get(BackendRepository).deleteBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
  });

  it('refuses to delete the data of the FUTO Backups backend', async () => {
    await ctx.module.get(BackendRepository).updateBackend(REPOSITORY_DEFAULT_CLOUD_UUID, {
      type: BackendType.Yucca,
      url: 'http://127.0.0.1:1',
      accessToken: 'token',
    });

    await expect(
      ctx.module.get(BackendService).deleteBackend(REPOSITORY_DEFAULT_CLOUD_UUID, {
        deleteData: true,
        detachSchedules: false,
      }),
    ).rejects.toThrow(BadRequestException);

    await ctx.module.get(BackendRepository).deleteBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
  });

  it('fails for an unknown backend', async () => {
    await expect(ctx.module.get(BackendService).getBackendReferences(randomUUID())).rejects.toThrow(NotFoundException);
  });
});
