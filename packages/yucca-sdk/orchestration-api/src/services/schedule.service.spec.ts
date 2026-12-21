import type { BackupStatus, RepositoryScheduleRequestDto } from '@futo-org/backups-api-client';
import { jest } from '@jest/globals';
import { Reflector } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { randomUUID } from 'node:crypto';
import { createPGlite } from '../bin/pglite.js';
import { BackendType, ConfigurationKey, JobName, JobStatus } from '../enum.js';
import type { GatewayEvent } from '../events/events.gateway.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { ConfigRepository } from '../repositories/config.repository.js';
import { DatabaseRepository } from '../repositories/database.repository.js';
import { JobRepository } from '../repositories/job.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';
import { RepositoryIntegrationImmichRepository } from '../repositories/repositoryIntegrationImmich.repository.js';
import { ScheduleRepository } from '../repositories/schedule.repository.js';
import { StorageRepository } from '../repositories/storage.repository.js';
import type { DB } from '../schema/index.js';
import { RESUME_BASE_DELAY_MS } from '../utils/backupResume.js';
import { ScheduleService } from './schedule.service.js';

type Events = { publish: (event: GatewayEvent) => void };

const noEvents: Events = { publish: () => {} };

type StructuredLog = (message: string, details: Record<string, unknown>) => void;

const createJobRepository = (db: Kysely<DB>, events = noEvents) =>
  new JobRepository(
    db,
    {} as never,
    new Reflector(),
    { hasLock: () => false } as never,
    {} as never,
    events as never,
    LoggingRepository.create(),
    {} as never,
    {} as never,
    {} as never,
    new DatabaseRepository(db, new StorageRepository(), LoggingRepository.create()),
  );

const createService = (
  db: Kysely<DB>,
  registry: SchedulerRegistry,
  events = noEvents,
  backend: Pick<BackendRepository, 'getBackend'> = new BackendRepository(db),
  { submitStructuredLog = () => {}, leader = true }: { submitStructuredLog?: StructuredLog; leader?: boolean } = {},
) =>
  new ScheduleService(
    events as never,
    new ScheduleRepository(db),
    registry,
    { hasLock: () => leader } as never,
    new RepositoryIntegrationImmichRepository(db),
    { submitStructuredLog } as never,
    createJobRepository(db, events),
    new ConfigRepository(db, { statePath: '/state' } as never, LoggingRepository.create()),
    new RepositoryRepository(db),
    backend as never,
  );

const minutesToMs = (count: number) => count * 60_000;

type Run = { status: JobStatus; ranFor?: number };

const reportingBackend = (submitMetricBackupEnd: (remoteId: string, status: BackupStatus) => void) => {
  const { promise: lastReported, resolve } = Promise.withResolvers<void>();
  const backend = {
    isMetricsCapable: () => true,
    submitMetricBackupEnd: (remoteId: string, status: BackupStatus) => {
      if (remoteId === 'queued') {
        resolve();
      }

      submitMetricBackupEnd(remoteId, status);
    },
  };

  return { lastReported, backendRepository: { getBackend: () => Promise.resolve({ backend } as never) } };
};

describe(ScheduleService.name, () => {
  let db: Kysely<DB>;
  let registry: SchedulerRegistry;
  let service: ScheduleService;

  beforeAll(async () => {
    const database = await createPGlite();
    db = new Kysely<DB>({ dialect: new PGliteDialect(database) });
    await new DatabaseRepository(db, new StorageRepository(), LoggingRepository.create()).runMigrations();
  }, 30_000);

  beforeEach(async () => {
    await db.deleteFrom('futo_backups_config').where('key', '=', ConfigurationKey.InstallationId).execute();
    await db.deleteFrom('futo_backups_integrations_immich_config').execute();
    await db.deleteFrom('futo_backups_schedule').execute();
    await db.deleteFrom('futo_backups_jobs').execute();
    registry = new SchedulerRegistry();
    service = createService(db, registry);
  });

  afterEach(() => {
    for (const id of registry.getCronJobs().keys()) {
      registry.deleteCronJob(id);
    }
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('persists one installation identity across concurrent access and service reloads', async () => {
    const config = new ConfigRepository(db, { statePath: '/state' } as never, LoggingRepository.create());
    const ids = await Promise.all([config.getInstallationId(), config.getInstallationId()]);
    expect(ids[0]).toMatch(/^[\da-f-]{36}$/);
    expect(ids[0]).toBe(ids[1]);
    const { defaults } = await service.getSchedules();
    const reloaded = createService(db, registry);
    expect(await reloaded.getScheduleDefaults()).toEqual(defaults);
    expect(await config.getInstallationId()).toBe(ids[0]);
  });

  it('spreads minutes and days across installations within valid overnight bounds', async () => {
    const minutes = new Set<number>();
    const weekdays = new Set<number>();
    const monthdays = new Set<number>();
    for (let i = 0; i < 128; i++) {
      await db
        .insertInto('futo_backups_config')
        .values({ key: ConfigurationKey.InstallationId, value: { id: `installation-${i}` } })
        .onConflict((oc) => oc.column('key').doUpdateSet({ value: { id: `installation-${i}` } }))
        .execute();
      const defaults = await service.getScheduleDefaults();
      const minute = Number(defaults.daily.split(' ')[0]);
      const weekday = Number(defaults.weekly.split(' ')[4]);
      const monthday = Number(defaults.monthly.split(' ')[2]);
      expect(minute).toBeGreaterThanOrEqual(0);
      expect(minute).toBeLessThan(60);
      expect(weekday).toBeGreaterThanOrEqual(0);
      expect(weekday).toBeLessThan(7);
      expect(monthday).toBeGreaterThanOrEqual(1);
      expect(monthday).toBeLessThanOrEqual(28);
      expect(defaults.daily).toBe(`${minute} 3 * * *`);
      expect(defaults.weekly).toBe(`${minute} 3 * * ${weekday}`);
      expect(defaults.monthly).toBe(`${minute} 3 ${monthday} * *`);
      minutes.add(minute);
      weekdays.add(weekday);
      monthdays.add(monthday);
    }

    expect(minutes.size).toBeGreaterThan(40);
    expect(weekdays.size).toBe(7);
    expect(monthdays.size).toBeGreaterThan(24);
  });

  it('keeps presets as chosen and registers them with the installation default expression', async () => {
    const { defaults } = await service.getSchedules();
    const { schedule } = await service.createSchedule({
      name: 'Preset',
      paused: true,
      cron: '@weekly',
      repositories: [],
    });
    expect(await new ScheduleRepository(db).get(schedule.id)).toMatchObject({ cron: '@weekly' });
    expect(String(registry.getCronJob(schedule.id).cronTime.source)).toBe(defaults.weekly);

    await service.updateSchedule(schedule.id, { cron: '@monthly' });
    expect(await new ScheduleRepository(db).get(schedule.id)).toMatchObject({ cron: '@monthly' });
    expect(String(registry.getCronJob(schedule.id).cronTime.source)).toBe(defaults.monthly);
  });

  it('reports the time zone its schedules run in', async () => {
    const { schedule } = await service.createSchedule({
      name: 'Custom',
      paused: true,
      cron: '0 3 * * *',
      repositories: [],
    });
    const { tz } = await service.getSchedules();
    expect(registry.getCronJob(schedule.id).cronTime.sendAt().zoneName).toBe(tz);
  });

  it('registers custom expressions as written', async () => {
    const { schedule } = await service.createSchedule({
      name: 'Custom',
      paused: true,
      cron: '17 4 * * 4',
      repositories: [],
    });
    expect(String(registry.getCronJob(schedule.id).cronTime.source)).toBe('17 4 * * 4');
  });

  it('resolves stored presets when registering schedules at bootstrap', async () => {
    const { defaults } = await service.getSchedules();
    const id = '6f6b0e8a-5c1a-4a43-9e0e-7d3f1f1c2b10';
    await new ScheduleRepository(db).create({ id, name: 'Stored', paused: true, cron: '@daily', ordering: [] });
    await service.bootstrap();
    expect(String(registry.getCronJob(id).cronTime.source)).toBe(defaults.daily);
  });

  it('follows the schedules another instance creates, changes and deletes', async () => {
    const published: GatewayEvent[] = [];
    const origin = createService(db, registry, { publish: (event) => published.push(event) });
    const otherRegistry = new SchedulerRegistry();
    const other = createService(db, otherRegistry);
    const forward = async () => {
      for (const event of published.splice(0)) {
        await other.onEvent(event);
      }
    };

    try {
      const { schedule } = await origin.createSchedule({
        name: 'Shared',
        paused: true,
        cron: '17 4 * * 4',
        repositories: [],
      });
      await forward();
      expect(String(otherRegistry.getCronJob(schedule.id).cronTime.source)).toBe('17 4 * * 4');

      await origin.updateSchedule(schedule.id, { cron: '5 1 * * *', paused: false });
      await forward();
      expect(String(otherRegistry.getCronJob(schedule.id).cronTime.source)).toBe('5 1 * * *');
      expect(otherRegistry.getCronJob(schedule.id).isActive).toBe(true);

      await origin.removeSchedule(schedule.id);
      await forward();
      expect(otherRegistry.doesExist('cron', schedule.id)).toBe(false);
    } finally {
      for (const id of otherRegistry.getCronJobs().keys()) {
        otherRegistry.deleteCronJob(id);
      }
    }
  });

  const runScheduleWithActiveBackups = async (backendRepository?: Pick<BackendRepository, 'getBackend'>) => {
    const backend = await db
      .insertInto('futo_backups_backends')
      .values({ configuration: { type: BackendType.Local, path: '/test-backups' } })
      .returningAll()
      .executeTakeFirstOrThrow();
    const [running, queued, idle] = await db
      .insertInto('futo_backups_repositories')
      .values(
        ['running', 'queued', 'idle'].map((remoteId) => ({ backendId: backend.id, remoteId, retentionPolicy: {} })),
      )
      .returningAll()
      .execute();
    const backupJob = (repositoryId: string, status: JobStatus) => ({
      name: JobName.RepositoryBackup,
      repositoryId,
      data: { repositoryId },
      status,
      logFilePath: 'logs/jobs/existing.jsonl',
    });
    await db
      .insertInto('futo_backups_jobs')
      .values([backupJob(running.id, JobStatus.Running), backupJob(queued.id, JobStatus.Queued)])
      .execute();

    const { promise: jobCreated, resolve } = Promise.withResolvers<void>();
    const scheduled = createService(
      db,
      registry,
      {
        publish: (event) => {
          if (event.type === 'JobCreate') {
            resolve();
          }
        },
      },
      backendRepository,
    );
    const { schedule } = await scheduled.createSchedule({
      name: 'Nightly',
      paused: true,
      cron: '@daily',
      repositories: [running.id, queued.id, idle.id],
    });

    await registry.getCronJob(schedule.id).fireOnTick();
    await jobCreated;

    return { running, queued, idle };
  };

  it('queues a scheduled backup only for repositories without one already queued or running', async () => {
    const { running, queued, idle } = await runScheduleWithActiveBackups();

    const jobs = await db
      .selectFrom('futo_backups_jobs')
      .select(['repositoryId', 'status'])
      .where('name', '=', JobName.RepositoryBackup)
      .orderBy('sequence')
      .execute();
    expect(jobs).toEqual([
      { repositoryId: running.id, status: JobStatus.Running },
      { repositoryId: queued.id, status: JobStatus.Queued },
      { repositoryId: idle.id, status: JobStatus.Queued },
    ]);
  });

  it('reports a skipped backup for each repository with one already queued or running', async () => {
    const reported: [string, BackupStatus][] = [];
    const { lastReported, backendRepository } = reportingBackend((remoteId, status) =>
      reported.push([remoteId, status]),
    );

    await runScheduleWithActiveBackups(backendRepository);
    await lastReported;

    expect(reported).toEqual([
      ['running', 'skipped'],
      ['queued', 'skipped'],
    ]);
  });

  it('keeps reporting skipped backups after one report fails', async () => {
    const reported: string[] = [];
    const { lastReported, backendRepository } = reportingBackend((remoteId) => {
      if (remoteId === 'running') {
        throw new Error('backend unavailable');
      }

      reported.push(remoteId);
    });

    await runScheduleWithActiveBackups(backendRepository);
    await lastReported;

    expect(reported).toEqual(['queued']);
  });

  const createReportedRepository = async (restoreOnly = false) => {
    const { id: backendId } = await db
      .insertInto('futo_backups_backends')
      .values({ configuration: { type: BackendType.Local, path: '/test-backups' } })
      .returningAll()
      .executeTakeFirstOrThrow();
    return db
      .insertInto('futo_backups_repositories')
      .values({ backendId, remoteId: randomUUID(), retentionPolicy: {}, restoreOnly })
      .returningAll()
      .executeTakeFirstOrThrow();
  };

  const createRepository = async () => {
    const backend = await db
      .insertInto('futo_backups_backends')
      .values({ configuration: { type: BackendType.Local, path: '/test-backups' } })
      .returningAll()
      .executeTakeFirstOrThrow();
    const repository = await db
      .insertInto('futo_backups_repositories')
      .values({ backendId: backend.id, remoteId: randomUUID(), retentionPolicy: {} })
      .returningAll()
      .executeTakeFirstOrThrow();

    return repository.id;
  };

  const createRepositoryWithBackups = async (...oldestFirst: Run[]) => {
    const repositoryId = await createRepository();
    const end = new Date(Date.UTC(2026, 11, 1));
    await db
      .insertInto('futo_backups_jobs')
      .values(
        oldestFirst.map(({ status, ranFor }) => ({
          name: JobName.RepositoryBackup,
          repositoryId,
          data: { repositoryId },
          status,
          logFilePath: 'logs/jobs/existing.jsonl',
          start: ranFor === undefined ? null : new Date(+end - ranFor),
          end,
        })),
      )
      .execute();

    return repositoryId;
  };

  const getQueuedBackups = (repositoryId: string) =>
    db
      .selectFrom('futo_backups_jobs')
      .select('data')
      .where('repositoryId', '=', repositoryId)
      .where('name', '=', JobName.RepositoryBackup)
      .where('status', '=', JobStatus.Queued)
      .execute();

  describe('resuming interrupted backups', () => {
    let delays: Map<string, number>;
    let decisions: Map<string, PromiseWithResolvers<string>>;
    let resumer: ScheduleService;

    const decision = (repositoryId: string) => {
      let decided = decisions.get(repositoryId);
      if (!decided) {
        decided = Promise.withResolvers<string>();
        decisions.set(repositoryId, decided);
      }

      return decided.promise;
    };

    const submitStructuredLog: StructuredLog = (message, { repositoryId, delay, reason }) => {
      if (message === 'Resuming interrupted backup') {
        delays.set(repositoryId as string, delay as number);
      }

      if (message === 'Queued resumed backup' || message === 'Not resuming interrupted backup') {
        void decision(repositoryId as string);
        decisions.get(repositoryId as string)!.resolve((reason as string | undefined) ?? 'queued');
      }
    };

    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      delays = new Map();
      decisions = new Map();
      resumer = createService(db, registry, noEvents, undefined, { submitStructuredLog });
    });

    afterEach(() => {
      resumer.beforeApplicationShutdown();
      jest.useRealTimers();
    });

    it('rebuilds the pending retry on restart and lets a newer manual backup supersede it', async () => {
      const repositoryId = await createRepositoryWithBackups({ status: JobStatus.Failed, ranFor: minutesToMs(14) });
      const { schedule } = await resumer.createSchedule({
        name: 'Nightly',
        paused: false,
        cron: '@daily',
        repositories: [repositoryId],
      });
      const retryAt = new Date(Date.now() + 120_000).toISOString();
      await db
        .updateTable('futo_backups_jobs')
        .set({ data: { repositoryId, scheduleId: schedule.id, retryAt } })
        .where('repositoryId', '=', repositoryId)
        .execute();
      await resumer.resumeInterruptedBackups();
      await jest.advanceTimersByTimeAsync(119_999);
      expect(await getQueuedBackups(repositoryId)).toEqual([]);
      const jobs = createJobRepository(db);
      const [retry] = await jobs.pendingUploadRetries(repositoryId);
      await jobs.queue({ name: JobName.RepositoryBackup, data: { repositoryId } });
      await jobs.queueUploadRetry(retry);
      expect(await getQueuedBackups(repositoryId)).toEqual([{ data: { repositoryId } }]);
    });

    it('fires the saved timer after restart', async () => {
      const repositoryId = await createRepositoryWithBackups({ status: JobStatus.Failed, ranFor: minutesToMs(14) });
      const { schedule } = await resumer.createSchedule({
        name: 'Daily',
        paused: false,
        cron: '@daily',
        repositories: [repositoryId],
      });
      const retryAt = new Date(Date.now() + 120_000).toISOString();
      await db
        .updateTable('futo_backups_jobs')
        .set({ data: { repositoryId, scheduleId: schedule.id, retryAt } })
        .where('repositoryId', '=', repositoryId)
        .execute();
      const queued = Promise.withResolvers<void>();
      const restarted = createService(db, registry, {
        publish: (event) => {
          if (event.type === 'JobCreate') {
            queued.resolve();
          }
        },
      });
      try {
        await restarted.resumeInterruptedBackups();
        await jest.advanceTimersByTimeAsync(120_000);
        await queued.promise;
        expect(await getQueuedBackups(repositoryId)).toEqual([
          { data: { repositoryId, scheduleId: schedule.id, retryAttempt: 1 } },
        ]);
      } finally {
        restarted.beforeApplicationShutdown();
      }
    });

    it('queues at most one retry of a scheduled failure', async () => {
      const repositoryId = await createRepositoryWithBackups({ status: JobStatus.Failed, ranFor: minutesToMs(14) });
      const { schedule } = await resumer.createSchedule({
        name: 'Nightly',
        paused: false,
        cron: '@daily',
        repositories: [repositoryId],
      });
      const retryAt = new Date().toISOString();
      await db
        .updateTable('futo_backups_jobs')
        .set({ data: { repositoryId, scheduleId: schedule.id, retryAt } })
        .where('repositoryId', '=', repositoryId)
        .execute();
      const jobs = createJobRepository(db);
      const [retry] = await jobs.pendingUploadRetries(repositoryId);
      await jobs.queueUploadRetry(retry);
      await jobs.queueUploadRetry(retry);
      expect(await getQueuedBackups(repositoryId)).toEqual([
        { data: { repositoryId, scheduleId: schedule.id, retryAttempt: 1 } },
      ]);
    });

    it('queues a resumed backup only for repositories whose latest backup was interrupted, after a short delay', async () => {
      const interrupted = await createRepositoryWithBackups(
        { status: JobStatus.Complete, ranFor: minutesToMs(30) },
        { status: JobStatus.Incomplete, ranFor: minutesToMs(20 * 60) },
      );
      const recovered = await createRepositoryWithBackups(
        { status: JobStatus.Incomplete, ranFor: minutesToMs(20 * 60) },
        { status: JobStatus.Complete, ranFor: minutesToMs(30) },
      );

      await resumer.resumeInterruptedBackups();
      expect([...delays]).toEqual([[interrupted, RESUME_BASE_DELAY_MS]]);

      await jest.advanceTimersByTimeAsync(RESUME_BASE_DELAY_MS - 1);
      expect(await getQueuedBackups(interrupted)).toEqual([]);

      await jest.advanceTimersByTimeAsync(1);
      expect(await decision(interrupted)).toBe('queued');
      expect(await getQueuedBackups(interrupted)).toEqual([{ data: { repositoryId: interrupted, resumed: true } }]);
      expect(await getQueuedBackups(recovered)).toEqual([]);
      expect(await createJobRepository(db).getLatest(interrupted, JobName.RepositoryBackup)).toMatchObject({
        status: JobStatus.Queued,
        resumed: true,
      });
    });

    it('backs off while interrupted runs keep dying before restic saved any progress', async () => {
      const crashing = await createRepositoryWithBackups(
        { status: JobStatus.Incomplete, ranFor: minutesToMs(20 * 60) },
        { status: JobStatus.Incomplete, ranFor: minutesToMs(1) },
        { status: JobStatus.Incomplete, ranFor: minutesToMs(2) },
      );

      await resumer.resumeInterruptedBackups();
      expect(delays.get(crashing)).toBe(RESUME_BASE_DELAY_MS * 4);

      await jest.advanceTimersByTimeAsync(RESUME_BASE_DELAY_MS * 4 - 1);
      expect(await getQueuedBackups(crashing)).toEqual([]);

      await jest.advanceTimersByTimeAsync(1);
      expect(await decision(crashing)).toBe('queued');
    });

    it('also resumes a backup that was still queued when it was interrupted', async () => {
      const neverStarted = await createRepositoryWithBackups({ status: JobStatus.Incomplete });

      await resumer.resumeInterruptedBackups();
      await jest.advanceTimersByTimeAsync(RESUME_BASE_DELAY_MS);

      expect(await decision(neverStarted)).toBe('queued');
    });

    it('does not resume when another backup was queued while it waited', async () => {
      const repositoryId = await createRepositoryWithBackups({ status: JobStatus.Incomplete, ranFor: minutesToMs(90) });

      await resumer.resumeInterruptedBackups();
      await createJobRepository(db).queue({ name: JobName.RepositoryBackup, data: { repositoryId } });
      await jest.advanceTimersByTimeAsync(RESUME_BASE_DELAY_MS);

      expect(await decision(repositoryId)).toBe('another backup was queued since');
      expect(await getQueuedBackups(repositoryId)).toEqual([{ data: { repositoryId } }]);
    });

    it('leaves the backups of paused schedules alone', async () => {
      const paused = await createRepositoryWithBackups({ status: JobStatus.Incomplete, ranFor: minutesToMs(90) });
      const active = await createRepositoryWithBackups({ status: JobStatus.Incomplete, ranFor: minutesToMs(90) });
      await resumer.createSchedule({ name: 'Paused', paused: true, cron: '@daily', repositories: [paused, active] });
      await resumer.createSchedule({ name: 'Active', paused: false, cron: '@daily', repositories: [active] });

      await resumer.resumeInterruptedBackups();
      await jest.advanceTimersByTimeAsync(RESUME_BASE_DELAY_MS);

      expect(await decision(paused)).toBe('its schedule is paused');
      expect(await decision(active)).toBe('queued');
    });

    it('leaves restore-only repositories alone', async () => {
      const repositoryId = await createRepositoryWithBackups({ status: JobStatus.Incomplete, ranFor: minutesToMs(90) });
      await db
        .updateTable('futo_backups_repositories')
        .set({ restoreOnly: true })
        .where('id', '=', repositoryId)
        .execute();

      await resumer.resumeInterruptedBackups();
      await jest.advanceTimersByTimeAsync(RESUME_BASE_DELAY_MS);

      expect(await decision(repositoryId)).toBe('the repository is restore-only');
      expect(await getQueuedBackups(repositoryId)).toEqual([]);
    });

    it('waits on one resume per repository however often leadership is reconciled', async () => {
      const repositoryId = await createRepositoryWithBackups({ status: JobStatus.Incomplete, ranFor: minutesToMs(90) });

      await resumer.resumeInterruptedBackups();
      await resumer.resumeInterruptedBackups();
      await jest.advanceTimersByTimeAsync(RESUME_BASE_DELAY_MS);

      expect(await decision(repositoryId)).toBe('queued');
      expect(await getQueuedBackups(repositoryId)).toHaveLength(1);
    });

    it('leaves interrupted backups to the leader', async () => {
      await createRepositoryWithBackups({ status: JobStatus.Incomplete, ranFor: minutesToMs(90) });
      const follower = createService(db, registry, noEvents, undefined, { submitStructuredLog, leader: false });

      await follower.resumeInterruptedBackups();

      expect(delays.size).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
  describe('reporting schedules', () => {
    let reports: [string, RepositoryScheduleRequestDto][];
    let failing: Set<string>;
    let held: PromiseWithResolvers<void> | undefined;
    let inFlight: number;
    let mostInFlight: number;
    let reporter: ScheduleService;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    const backend = {
      isMetricsCapable: () => true,
      isSignedOut: () => false,
      reportSchedule: async (remoteId: string, schedule: RepositoryScheduleRequestDto) => {
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        try {
          await held?.promise;
          if (failing.delete(remoteId)) {
            throw new Error('backend unavailable');
          }

          reports.push([remoteId, schedule]);
        } finally {
          inFlight -= 1;
        }
      },
    };
    const backendRepository = { getBackend: () => Promise.resolve({ backend } as never) };

    const reportsFor = (remoteId: string) => reports.filter(([id]) => id === remoteId).map(([, schedule]) => schedule);

    beforeEach(() => {
      reports = [];
      failing = new Set();
      held = undefined;
      inFlight = 0;
      mostInFlight = 0;
      reporter = createService(db, registry, noEvents, backendRepository);
    });

    it('reports the expressions a repository runs on, in the server time zone', async () => {
      const repository = await createReportedRepository();
      const { defaults } = await reporter.getSchedules();

      await reporter.createSchedule({ name: 'Daily', paused: false, cron: '@daily', repositories: [repository.id] });

      expect(reportsFor(repository.remoteId)).toEqual([
        { schedules: [{ cron: defaults.daily, timezone }], paused: false },
      ]);
    });

    it('leaves out paused schedules while another one still runs', async () => {
      const repository = await createReportedRepository();

      await reporter.createSchedule({ name: 'Paused', paused: true, cron: '0 1 * * *', repositories: [repository.id] });
      await reporter.createSchedule({
        name: 'Active',
        paused: false,
        cron: '0 2 * * *',
        repositories: [repository.id],
      });

      expect(reportsFor(repository.remoteId).at(-1)).toEqual({
        schedules: [{ cron: '0 2 * * *', timezone }],
        paused: false,
      });
    });

    it('reports a repository as paused once every schedule is paused', async () => {
      const repository = await createReportedRepository();
      const { schedule } = await reporter.createSchedule({
        name: 'Daily',
        paused: false,
        cron: '0 2 * * *',
        repositories: [repository.id],
      });

      await reporter.updateSchedule(schedule.id, { paused: true });

      expect(reportsFor(repository.remoteId).at(-1)).toEqual({
        schedules: [{ cron: '0 2 * * *', timezone }],
        paused: true,
      });
    });

    it('leaves the schedule of a restore-only repository to the installation that backs it up', async () => {
      const repository = await createReportedRepository(true);

      await reporter.createSchedule({ name: 'Daily', paused: false, cron: '0 2 * * *', repositories: [repository.id] });

      expect(reportsFor(repository.remoteId)).toEqual([]);
    });

    it('clears the schedule once a repository becomes restore-only', async () => {
      const repository = await createReportedRepository();
      await reporter.createSchedule({ name: 'Daily', paused: false, cron: '0 2 * * *', repositories: [repository.id] });

      await db
        .updateTable('futo_backups_repositories')
        .set({ restoreOnly: true })
        .where('id', '=', repository.id)
        .execute();
      await reporter.onRestoreOnlyChanged(repository.id, true);
      await reporter.reportSchedules();

      expect(reportsFor(repository.remoteId)).toEqual([
        { schedules: [{ cron: '0 2 * * *', timezone }], paused: false },
        { schedules: [], paused: false },
      ]);
    });

    it('retries a failed report on its own', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      try {
        const repository = await createReportedRepository();
        failing.add(repository.remoteId);

        await reporter.createSchedule({
          name: 'Daily',
          paused: false,
          cron: '0 2 * * *',
          repositories: [repository.id],
        });
        expect(reportsFor(repository.remoteId)).toEqual([]);

        await jest.advanceTimersByTimeAsync(15 * 60_000);
        expect(reportsFor(repository.remoteId)).toHaveLength(1);
      } finally {
        reporter.beforeApplicationShutdown();
        jest.useRealTimers();
      }
    });

    it('stops retrying on shutdown', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      try {
        const repository = await createReportedRepository();
        failing.add(repository.remoteId);
        await reporter.createSchedule({
          name: 'Daily',
          paused: false,
          cron: '0 2 * * *',
          repositories: [repository.id],
        });

        reporter.beforeApplicationShutdown();
        await jest.advanceTimersByTimeAsync(15 * 60_000);

        expect(reportsFor(repository.remoteId)).toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('sends one report at a time so the latest schedule lands last', async () => {
      const repository = await createReportedRepository();
      const { schedule } = await reporter.createSchedule({
        name: 'Daily',
        paused: false,
        cron: '0 2 * * *',
        repositories: [repository.id],
      });
      held = Promise.withResolvers();

      const first = reporter.updateSchedule(schedule.id, { cron: '0 4 * * *' });
      while (inFlight === 0) {
        await new Promise(setImmediate);
      }
      const second = reporter.updateSchedule(schedule.id, { cron: '0 5 * * *' });
      for (let tick = 0; tick < 20; tick++) {
        await new Promise(setImmediate);
      }
      held.resolve();
      await Promise.all([first, second]);

      expect(mostInFlight).toBe(1);
      expect(reportsFor(repository.remoteId).map(({ schedules }) => schedules[0]!.cron)).toEqual([
        '0 2 * * *',
        '0 4 * * *',
        '0 5 * * *',
      ]);
    });

    it('reports each expression once and keeps the most frequent ones within the server limit', async () => {
      const repository = await createReportedRepository();
      await reporter.createSchedule({ name: 'Twin', paused: false, cron: '0 2 * * *', repositories: [repository.id] });
      await reporter.createSchedule({ name: 'Twin', paused: false, cron: '0 2 * * *', repositories: [repository.id] });
      expect(reportsFor(repository.remoteId).at(-1)!.schedules).toEqual([{ cron: '0 2 * * *', timezone }]);

      for (let day = 1; day <= 40; day++) {
        await reporter.createSchedule({
          name: `Monthly ${day}`,
          paused: false,
          cron: `0 ${day <= 28 ? 4 : 5} ${day <= 28 ? day : day - 28} * *`,
          repositories: [repository.id],
        });
      }
      await reporter.createSchedule({
        name: 'Hourly',
        paused: false,
        cron: '59 * * * *',
        repositories: [repository.id],
      });

      const { schedules } = reportsFor(repository.remoteId).at(-1)!;
      expect(schedules).toHaveLength(32);
      expect(schedules).toContainEqual({ cron: '59 * * * *', timezone });
      expect(schedules).toContainEqual({ cron: '0 2 * * *', timezone });
    });

    it('only sends a schedule again once it changes', async () => {
      const repository = await createReportedRepository();
      const { schedule } = await reporter.createSchedule({
        name: 'Daily',
        paused: false,
        cron: '0 2 * * *',
        repositories: [repository.id],
      });

      await reporter.reportSchedules();
      await reporter.reconcile();
      await reporter.updateSchedule(schedule.id, { cron: '0 4 * * *' });

      expect(reportsFor(repository.remoteId).map(({ schedules }) => schedules[0]!.cron)).toEqual([
        '0 2 * * *',
        '0 4 * * *',
      ]);
    });

    it('sends the schedule again after a failed report', async () => {
      const repository = await createReportedRepository();
      failing.add(repository.remoteId);

      await reporter.createSchedule({ name: 'Daily', paused: false, cron: '0 2 * * *', repositories: [repository.id] });
      expect(reportsFor(repository.remoteId)).toEqual([]);

      await reporter.reportSchedules();
      expect(reportsFor(repository.remoteId)).toHaveLength(1);
    });

    it('leaves reporting to the leader', async () => {
      const repository = await createReportedRepository();
      const follower = createService(db, registry, noEvents, backendRepository, { leader: false });

      await follower.createSchedule({ name: 'Daily', paused: false, cron: '0 2 * * *', repositories: [repository.id] });

      expect(reportsFor(repository.remoteId)).toEqual([]);
    });
  });
});
