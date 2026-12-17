import { ResticBackupCommandCouldNotReadSourceDataError } from '@futo-org/restic-wrapper';
import { SchedulerRegistry } from '@nestjs/schedule';
import { JobName, JobStatus } from '../src/enum.js';
import { JobRepository } from '../src/repositories/job.repository.js';
import { ModuleConfigRepository } from '../src/repositories/moduleConfig.repository.js';
import { RepositoryIntegrationImmichRepository } from '../src/repositories/repositoryIntegrationImmich.repository.js';
import { RepositoryService } from '../src/services/repository.service.js';
import { ScheduleService } from '../src/services/schedule.service.js';
import { createTestingModule, TestContext, waitFor, waitForEvent } from './testUtils.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestingModule();
}, 15_000);

afterAll(async () => {
  await ctx.app.close();
});

describe('Schedule', () => {
  it('does not execute backups when lock is required but not acquired', async () => {
    const moduleConfig = ctx.module.get(ModuleConfigRepository);
    const repositoryService = ctx.module.get(RepositoryService);
    const scheduleService = ctx.module.get(ScheduleService);

    moduleConfig.update({ requireLock: true });

    const { repository } = await repositoryService.createRepository(
      { name: 'Locked Repo', worm: false, paths: ['/tmp/test'] },
      ctx.backendId,
    );

    const { schedule } = await scheduleService.createSchedule({
      name: 'Locked Schedule',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [repository.id],
    });

    ctx.resticMock.backup.mockReset();
    void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(ctx.resticMock.backup).not.toHaveBeenCalled();

    moduleConfig.update({ requireLock: false });
  });

  it('skips task creation when schedule has no repositories', async () => {
    const { schedule } = await ctx.module.get(ScheduleService).createSchedule({
      name: 'Empty Schedule',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [],
    });

    const scheduleUpdate = waitForEvent(ctx.events, 'ScheduleUpdate');

    ctx.resticMock.backup.mockReset();
    void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();

    await expect(scheduleUpdate).resolves.toEqual(
      expect.objectContaining({
        type: 'ScheduleUpdate',
        scheduleId: schedule.id,
        schedule: expect.objectContaining({ lastRun: expect.any(String) }),
      }),
    );

    expect(ctx.resticMock.backup).not.toHaveBeenCalled();
  });

  it('runs backups for each repository in the schedule', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const scheduleService = ctx.module.get(ScheduleService);

    const { repository: repo1 } = await repositoryService.createRepository(
      { name: 'Scheduled Repo 1', worm: false, paths: ['/tmp/test1'] },
      ctx.backendId,
    );

    const { repository: repo2 } = await repositoryService.createRepository(
      { name: 'Scheduled Repo 2', worm: false, paths: ['/tmp/test2'] },
      ctx.backendId,
    );

    const { schedule } = await scheduleService.createSchedule({
      name: 'Multi Schedule',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [repo1.id, repo2.id],
    });

    const lastRunEvent = waitForEvent(
      ctx.events,
      'ScheduleUpdate',
      (event) => event.type === 'ScheduleUpdate' && event.schedule.lastRun !== undefined,
    );
    const lastFinishedEvent = waitForEvent(
      ctx.events,
      'ScheduleUpdate',
      (event) => event.type === 'ScheduleUpdate' && event.schedule.lastFinished !== undefined,
    );

    ctx.resticMock.backup.mockReset();
    void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();

    await expect(lastRunEvent).resolves.toEqual(
      expect.objectContaining({
        scheduleId: schedule.id,
        schedule: expect.objectContaining({ lastRun: expect.any(String) }),
      }),
    );
    await expect(lastFinishedEvent).resolves.toEqual(expect.objectContaining({ scheduleId: schedule.id }));

    expect(ctx.resticMock.backup.mock.calls.map((call) => call[3])).toEqual([['/tmp/test1'], ['/tmp/test2']]);
  });

  it('skips restore-only repositories', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const scheduleService = ctx.module.get(ScheduleService);

    const { repository: writable } = await repositoryService.createRepository(
      { name: 'Writable Repo', worm: false, paths: ['/tmp/writable'] },
      ctx.backendId,
    );
    const { repository: restoreOnly } = await repositoryService.createRepository(
      { name: 'Restore-only Repo', worm: false, paths: ['/tmp/restore-only'] },
      ctx.backendId,
    );
    await repositoryService.updateRepository(restoreOnly.id, { restoreOnly: true });

    const { schedule } = await scheduleService.createSchedule({
      name: 'Restore-only Schedule',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [restoreOnly.id, writable.id],
    });

    const lastFinishedEvent = waitForEvent(
      ctx.events,
      'ScheduleUpdate',
      (event) =>
        event.type === 'ScheduleUpdate' &&
        event.scheduleId === schedule.id &&
        event.schedule.lastFinished !== undefined,
    );

    ctx.resticMock.backup.mockReset();
    void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();
    await lastFinishedEvent;

    expect(ctx.resticMock.backup.mock.calls.map((call) => call[3])).toEqual([['/tmp/writable']]);
  });

  it('continues to next repository when a backup fails', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const scheduleService = ctx.module.get(ScheduleService);

    const { repository: failRepo } = await repositoryService.createRepository(
      { name: 'Fail Repo', worm: false, paths: ['/tmp/fail'] },
      ctx.backendId,
    );

    const { repository: successRepo } = await repositoryService.createRepository(
      { name: 'Success Repo', worm: false, paths: ['/tmp/success'] },
      ctx.backendId,
    );

    ctx.resticMock.backup.mockReset();
    ctx.resticMock.backup.mockRejectedValueOnce(new Error('Simulated backup failure'));

    const { schedule } = await scheduleService.createSchedule({
      name: 'Resilient Schedule',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [failRepo.id, successRepo.id],
    });

    void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();

    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(ctx.resticMock.backup).toHaveBeenCalledTimes(2);

    ctx.resticMock.backup.mockReset();
  });

  it('records warn rather than failed when source data could not be read', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const scheduleService = ctx.module.get(ScheduleService);

    const { repository: warnRepo } = await repositoryService.createRepository(
      { name: 'Warn Repo', worm: false, paths: ['/tmp/warn'] },
      ctx.backendId,
    );

    ctx.resticMock.backup.mockReset();
    ctx.resticMock.backup.mockRejectedValue(new ResticBackupCommandCouldNotReadSourceDataError('unreadable'));

    const statuses: JobStatus[] = [];
    ctx.events.on((event) => {
      if (event.type === 'JobUpdate' && event.repositoryId === warnRepo.id && event.job.status) {
        statuses.push(event.job.status);
      }
    });

    const { schedule } = await scheduleService.createSchedule({
      name: 'Warn Schedule',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [warnRepo.id],
    });

    void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();

    await waitFor(() => statuses.includes(JobStatus.Warn));

    expect(statuses).not.toContain(JobStatus.Failed);

    ctx.resticMock.backup.mockReset();
  });

  it('links new repositories and applies the given ordering on update', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const scheduleService = ctx.module.get(ScheduleService);

    const { repository: existing } = await repositoryService.createRepository(
      { name: 'Existing Repo', worm: false },
      ctx.backendId,
    );

    const { repository: added } = await repositoryService.createRepository(
      { name: 'Added Repo', worm: false },
      ctx.backendId,
    );

    const { schedule } = await scheduleService.createSchedule({
      name: 'Ordering Schedule',
      paused: false,
      cron: '0 0 1 1 *',
      repositories: [existing.id],
    });

    const { schedule: updated } = await scheduleService.updateSchedule(schedule.id, {
      repositories: [added.id, existing.id],
    });

    expect(updated.repositories).toEqual([added.id, existing.id]);
  });

  it('rejects deletion when schedule is managed by Immich integration', async () => {
    const repositoryService = ctx.module.get(RepositoryService);
    const scheduleService = ctx.module.get(ScheduleService);
    const immichRepository = ctx.module.get(RepositoryIntegrationImmichRepository);

    const { repository } = await repositoryService.createRepository(
      { name: 'Immich Repo', worm: false },
      ctx.backendId,
    );

    const { schedule } = await scheduleService.createSchedule({
      name: 'Immich Schedule',
      paused: false,
      cron: '0 2 * * *',
      repositories: [repository.id],
    });

    await immichRepository.upsert(repository.id, schedule.id, {
      dataFolders: [],
      backupConfiguration: false,
      libraries: ['all'],
    });

    await expect(scheduleService.removeSchedule(schedule.id)).rejects.toThrow('Schedule managed by Immich integration');

    await immichRepository.delete();
  });
});

describe('Backup order', () => {
  let active: Set<string>;
  let started: string[];
  let mostAtOnce: number;

  beforeEach(() => {
    active = new Set();
    started = [];
    mostAtOnce = 0;
    ctx.resticMock.backup.mockReset();
  });

  afterAll(() => {
    ctx.resticMock.backup.mockReset();
  });

  const createRepositories = async (...names: string[]) => {
    const repositories = [];
    for (const name of names) {
      const { repository } = await ctx.module
        .get(RepositoryService)
        .createRepository({ name: `Order ${name}`, worm: false, paths: [`/tmp/order-${name}`] }, ctx.backendId);
      repositories.push(repository.id);
    }

    return repositories;
  };

  const runSchedule = async (repositories: string[], concurrent?: boolean) => {
    const { schedule } = await ctx.module.get(ScheduleService).createSchedule({
      name: 'Order Schedule',
      paused: false,
      cron: '0 0 1 1 *',
      concurrent,
      repositories,
    });
    const finished = waitForEvent(
      ctx.events,
      'ScheduleUpdate',
      (event) =>
        event.type === 'ScheduleUpdate' &&
        event.scheduleId === schedule.id &&
        event.schedule.lastFinished !== undefined,
    );

    void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();

    return finished;
  };

  const backUp = (until: (path: string, signal: AbortSignal) => Promise<void>) =>
    ctx.resticMock.backup.mockImplementation((async (...args: unknown[]) => {
      const [path] = args[3] as string[];
      active.add(path);
      started.push(path);
      mostAtOnce = Math.max(mostAtOnce, active.size);
      try {
        await until(path, args[5] as AbortSignal);
      } finally {
        active.delete(path);
      }
    }) as never);

  const untilAborted = (signal: AbortSignal) =>
    new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));

  const backupStatus = async (repositoryId: string) =>
    (
      await ctx.db
        .selectFrom('futo_backups_jobs')
        .select('status')
        .where('repositoryId', '=', repositoryId)
        .where('name', '=', JobName.RepositoryBackup)
        .orderBy('sequence', 'desc')
        .executeTakeFirstOrThrow()
    ).status;

  const runningBackup = async (repositoryId: string) =>
    (await ctx.module.get(JobRepository).getActiveForRepository(repositoryId, JobName.RepositoryBackup))!.id;

  it('backs up one repository after another in the listed order by default', async () => {
    const [first, second] = await createRepositories('first', 'second');
    backUp(() => new Promise((resolve) => setTimeout(resolve, 20)));

    await runSchedule([second, first]);

    expect(started).toEqual(['/tmp/order-second', '/tmp/order-first']);
    expect(mostAtOnce).toBe(1);
  });

  it('backs up the repositories of a concurrent schedule at the same time', async () => {
    const repositories = await createRepositories('together-1', 'together-2');
    const bothStarted = Promise.withResolvers<void>();
    backUp(async () => {
      if (started.length === 2) {
        bothStarted.resolve();
      }
      await bothStarted.promise;
    });

    await runSchedule(repositories, true);

    expect(started.toSorted()).toEqual(['/tmp/order-together-1', '/tmp/order-together-2']);
    expect(mostAtOnce).toBe(2);
  });

  it.each([
    { mode: 'one after another', concurrent: false },
    { mode: 'at the same time', concurrent: true },
  ])('keeps backing up the other repositories when one fails, $mode', async ({ concurrent }) => {
    const [failing, passing] = await createRepositories(`fail-${concurrent}`, `pass-${concurrent}`);
    backUp((path) =>
      path === `/tmp/order-fail-${concurrent}`
        ? Promise.reject(new Error('Simulated backup failure'))
        : Promise.resolve(),
    );

    await runSchedule([failing, passing], concurrent);

    expect(started).toHaveLength(2);
    await expect(backupStatus(failing)).resolves.toBe(JobStatus.Failed);
    await expect(backupStatus(passing)).resolves.toBe(JobStatus.Complete);
  });

  it('cancels one backup of a concurrent schedule and leaves the other running', async () => {
    const [cancelled, kept] = await createRepositories('cancelled', 'kept');
    const release = Promise.withResolvers<void>();
    backUp((path, signal) => (path === '/tmp/order-kept' ? release.promise : untilAborted(signal)));

    const finished = runSchedule([cancelled, kept], true);
    await waitFor(() => started.length === 2);

    const jobs = ctx.module.get(JobRepository);
    const cancelledJob = await runningBackup(cancelled);
    await jobs.cancel(cancelledJob);

    await expect(jobs.wait(cancelledJob)).rejects.toThrow('Cancelled by user action');
    expect(active).toEqual(new Set(['/tmp/order-kept']));
    await expect(backupStatus(cancelled)).resolves.toBe(JobStatus.Cancelled);
    await expect(backupStatus(kept)).resolves.toBe(JobStatus.Running);

    release.resolve();
    await finished;
    await expect(backupStatus(kept)).resolves.toBe(JobStatus.Complete);
  });

  it('stops every running backup once it is no longer the leader', async () => {
    const repositories = await createRepositories('step-down-1', 'step-down-2');
    backUp((_path, signal) => untilAborted(signal));

    const finished = runSchedule(repositories, true);
    await waitFor(() => started.length === 2);

    await ctx.module.get(JobRepository).stepDown();
    await finished;

    expect(active.size).toBe(0);
    await expect(Promise.all(repositories.map((id) => backupStatus(id)))).resolves.toEqual([
      JobStatus.Incomplete,
      JobStatus.Incomplete,
    ]);
  });
});
