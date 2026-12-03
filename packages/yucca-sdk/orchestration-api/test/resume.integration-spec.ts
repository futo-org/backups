import { jest } from '@jest/globals';
import { JobName, JobStatus } from '../src/enum.js';
import { type GatewayEvent } from '../src/events/events.gateway.js';
import { JobRepository } from '../src/repositories/job.repository.js';
import { RepositoryService } from '../src/services/repository.service.js';
import { ScheduleService } from '../src/services/schedule.service.js';
import { RESUME_MAX_DELAY_MS } from '../src/utils/backupResume.js';
import { createTestingModule, TestContext, waitForEvent } from './testUtils.js';

let ctx: TestContext;
let repositoryId: string;

const getJob = (id: string) =>
  ctx.db.selectFrom('futo_backups_jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

const startBlockedBackup = async () => {
  const started = Promise.withResolvers<void>();
  ctx.resticMock.backup.mockImplementationOnce(
    (...args: unknown[]) =>
      new Promise((_, reject) => {
        started.resolve();
        const signal = args[5] as AbortSignal;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }) as never,
  );

  const jobs = ctx.module.get(JobRepository);
  const id = await jobs.queue({ name: JobName.RepositoryBackup, data: { repositoryId } });
  const settled = jobs.wait(id).catch(() => {});
  await started.promise;

  return { jobs, id, settled };
};

beforeEach(async () => {
  ctx = await createTestingModule();

  const { repository } = await ctx.module
    .get(RepositoryService)
    .createRepository({ name: 'Resume', worm: false, paths: ['/tmp/resume'] }, ctx.backendId);
  repositoryId = repository.id;
}, 15_000);

afterEach(async () => {
  jest.useRealTimers();
  await ctx.app.close();
});

describe('resuming interrupted backups', () => {
  it('resumes a backup the server shut down gracefully in the middle of', async () => {
    const { jobs, id } = await startBlockedBackup();

    await jobs.beforeApplicationShutdown();

    const interrupted = await getJob(id);
    expect(interrupted.status).toBe(JobStatus.Incomplete);
    expect(interrupted.outcome?.errors).toEqual(expect.arrayContaining([expect.stringContaining('shut down')]));

    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const resumed = waitForEvent(
      ctx.events,
      'JobCreate',
      (event) => event.type === 'JobCreate' && event.job.repositoryId === repositoryId,
    );

    await ctx.module.get(ScheduleService).resumeInterruptedBackups();
    await jest.advanceTimersByTimeAsync(RESUME_MAX_DELAY_MS);

    const { job } = (await resumed) as Extract<GatewayEvent, { type: 'JobCreate' }>;
    expect(job).toMatchObject({ name: JobName.RepositoryBackup, status: JobStatus.Queued, resumed: true });
  });

  it('leaves a backup the user cancelled alone', async () => {
    const { jobs, id, settled } = await startBlockedBackup();

    await jobs.cancel(id);
    await settled;

    await expect(getJob(id)).resolves.toMatchObject({ status: JobStatus.Cancelled });
    await expect(jobs.getInterruptedRepositoryIds(JobName.RepositoryBackup)).resolves.not.toContain(repositoryId);
  });
});
