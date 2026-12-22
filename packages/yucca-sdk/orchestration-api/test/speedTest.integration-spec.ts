import { getAuth, listSpeedTestResults } from '@futo-org/backups-api-client';
import { jest } from '@jest/globals';
import { SchedulerRegistry } from '@nestjs/schedule';
import { AddressInfo } from 'node:net';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../src/const.js';
import { SpeedTestDto } from '../src/dto/speedTest.dto.js';
import { BackendType, JobName, SpeedTestBlocker, SpeedTestReason, SpeedTestState } from '../src/enum.js';
import { BackendRepository } from '../src/repositories/backend.repository.js';
import { JobRepository } from '../src/repositories/job.repository.js';
import { RepositoryService } from '../src/services/repository.service.js';
import { ScheduleService } from '../src/services/schedule.service.js';
import { SpeedTestService } from '../src/services/speedTest.service.js';
import { yuccaWellKnown } from '../src/wellKnown.js';
import { fakeResticProxyResult, installFakeResticProxy, isAlive } from './fakeResticProxy.js';
import { createTestingModule, TestContext, waitForEvent } from './testUtils.js';

let ctx: TestContext;
let proxy: ReturnType<typeof installFakeResticProxy>;
let baseUrl: string;
let repositoryId: string;

const reached = async (state: SpeedTestState) => {
  const event = await waitForEvent(
    ctx.events,
    'SpeedTestUpdate',
    (event) => event.type === 'SpeedTestUpdate' && event.test.state === state,
  );
  return (event as { test: SpeedTestDto }).test;
};

const holdBackup = () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  ctx.resticMock.backup.mockImplementationOnce((async () => {
    started.resolve();
    await finish.promise;
  }) as never);

  return { started: started.promise, finish: finish.resolve };
};

const request = async (method: string, path = '') => {
  const response = await fetch(`${baseUrl}/futo-backups/speed-test${path}`, { method });
  const isJson = response.headers.get('content-type')?.includes('json');
  return { status: response.status, body: isJson ? await response.json() : await response.text(), response };
};

beforeAll(async () => {
  proxy = installFakeResticProxy();
  jest.spyOn(yuccaWellKnown, 'getBaseUrl').mockResolvedValue('http://yucca.test');
  (getAuth as jest.Mock).mockResolvedValue({ features: { 'speed-test': true }, connectionId: null } as never);
  (listSpeedTestResults as jest.Mock).mockResolvedValue({ results: [fakeResticProxyResult] } as never);

  ctx = await createTestingModule();
  await ctx.app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${(ctx.app.getHttpServer().address() as AddressInfo).port}`;

  await ctx.module.get(BackendRepository).updateBackend(REPOSITORY_DEFAULT_CLOUD_UUID, {
    type: BackendType.Yucca,
    accessToken: 'session-token',
  });
  const { repository } = await ctx.module
    .get(RepositoryService)
    .createRepository({ name: 'Photos', worm: false, paths: ['/tmp/photos'] }, ctx.backendId);
  repositoryId = repository.id;
}, 15_000);

afterAll(async () => {
  await ctx.app.close();
  proxy.uninstall();
  jest.restoreAllMocks();
});

beforeEach(async () => {
  await ctx.module.get(SpeedTestService).cancel();
  proxy.play('result');
});

describe('Speed test', () => {
  it('starts, reports and lists a test over the API', async () => {
    await expect(request('GET')).resolves.toMatchObject({
      status: 200,
      body: { available: true, blockedBy: null, connections: expect.any(Number) },
    });

    const finished = reached(SpeedTestState.Finished);
    await expect(request('POST')).resolves.toMatchObject({ status: 201, body: { state: SpeedTestState.Starting } });
    await finished;

    await expect(request('GET')).resolves.toMatchObject({
      body: { test: { state: SpeedTestState.Finished, result: { id: fakeResticProxyResult.id } } },
    });
    await expect(request('GET', '/results')).resolves.toMatchObject({
      status: 200,
      body: { results: [fakeResticProxyResult] },
    });
  });

  it('cancels a test over the API', async () => {
    proxy.play('hang');
    const waiting = reached(SpeedTestState.Waiting);
    await request('POST');
    await waiting;

    await expect(request('DELETE')).resolves.toMatchObject({ status: 204 });

    await expect(request('GET')).resolves.toMatchObject({
      body: { test: { state: SpeedTestState.Cancelled, reason: null } },
    });
  });

  it.each([
    ['', 'dark'],
    ['?theme=light', 'light'],
  ])('serves the image for %p as a PNG in %s', async (query, theme) => {
    const { status, body, response } = await request('GET', `/results/${fakeResticProxyResult.id}/image${query}`);

    expect(status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(body).toBe(`image of ${fakeResticProxyResult.id} in ${theme}`);
  });

  it.each([
    [`/results/${fakeResticProxyResult.id}/image?theme=sepia`, 400],
    ['/results/not-an-id/image', 400],
    ['/results/0b0a7c52-6d4e-4c0c-8b2c-1f5c0f3f9d11/image', 404],
  ])('answers %s with %s', async (path, status) => {
    await expect(request('GET', path)).resolves.toMatchObject({ status });
  });

  it('does not start while a backup runs', async () => {
    const backup = holdBackup();
    const { jobId } = await ctx.module.get(RepositoryService).createBackup(repositoryId);
    try {
      await backup.started;

      await expect(request('GET')).resolves.toMatchObject({ body: { blockedBy: SpeedTestBlocker.Backup } });
      await expect(request('POST')).resolves.toMatchObject({
        status: 409,
        body: { reason: SpeedTestReason.BackupStarted },
      });
    } finally {
      backup.finish();
      await ctx.module.get(JobRepository).wait(jobId);
    }
    await expect(request('GET')).resolves.toMatchObject({ body: { blockedBy: null } });
  });

  it.each(['a user', 'a schedule'])('stops when a backup that %s started begins', async (source) => {
    proxy.play('hang');
    const waiting = reached(SpeedTestState.Waiting);
    await ctx.module.get(SpeedTestService).start();
    await waiting;
    const { pid } = proxy.calls().at(-1)!;

    const backup = holdBackup();
    try {
      const cancelled = reached(SpeedTestState.Cancelled);
      if (source === 'a user') {
        await ctx.module.get(RepositoryService).createBackup(repositoryId);
      } else {
        const { schedule } = await ctx.module
          .get(ScheduleService)
          .createSchedule({ name: 'Nightly', paused: false, cron: '0 0 1 1 *', repositories: [repositoryId] });
        void ctx.module.get(SchedulerRegistry).getCronJob(schedule.id).fireOnTick();
      }
      await backup.started;

      await expect(cancelled).resolves.toMatchObject({ reason: SpeedTestReason.BackupStarted });
      expect(isAlive(pid)).toBe(false);
    } finally {
      backup.finish();
      const jobs = ctx.module.get(JobRepository);
      const job = await jobs.getActive(JobName.RepositoryBackup);
      if (job) {
        await jobs.wait(job.id);
      }
    }
  });
});
