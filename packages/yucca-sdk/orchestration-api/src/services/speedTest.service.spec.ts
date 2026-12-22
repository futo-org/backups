import { jest } from '@jest/globals';
import { fakeResticProxyResult, installFakeResticProxy, isAlive } from '../../test/fakeResticProxy.js';
import { YuccaBackend } from '../backends/yucca.backend.js';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../const.js';
import { SpeedTestDto, SpeedTestResultDto } from '../dto/speedTest.dto.js';
import {
  BackendType,
  JobName,
  JobStatus,
  SpeedTestBlocker,
  SpeedTestImageTheme,
  SpeedTestReason,
  SpeedTestState,
  SpeedTestTrigger,
} from '../enum.js';
import { GatewayEvent } from '../events/events.gateway.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { SpeedTestService } from './speedTest.service.js';

const CONNECTION_ID = '0e6a2f7e-5a51-4d0c-b9f7-0f4bfa1c1a10';

const jobUpdate = (name: JobName, status = JobStatus.Running) =>
  ({ type: 'JobUpdate', jobId: 'job-1', job: { name, status } }) as GatewayEvent;

const makeService = ({
  features = { 'speed-test': true },
  isInstalled = true,
  isConnected = true,
  results = [],
}: {
  features?: Record<string, unknown>;
  isInstalled?: boolean;
  isConnected?: boolean;
  results?: SpeedTestResultDto[];
} = {}) => {
  const configuration = { type: BackendType.Yucca, accessToken: 'session-token', url: 'https://backups.example' };
  const backend = new YuccaBackend(configuration as never);
  jest.spyOn(backend, 'getAuth').mockResolvedValue({ features, connectionId: CONNECTION_ID } as never);
  jest.spyOn(backend, 'getSpeedTestResults').mockResolvedValue({ results } as never);

  const backends = {
    getBackend: jest.fn(() => Promise.resolve(isConnected ? { configuration, backend } : undefined)),
  };
  const config = { getCloudConnections: jest.fn(() => Promise.resolve(16)) };
  const jobs = { getActive: jest.fn(() => Promise.resolve(undefined as { name: JobName } | undefined)) };
  const proxyPool = { isAvailable: jest.fn(() => Promise.resolve(isInstalled)) };
  const telemetry = { submitStructuredLog: jest.fn() };
  const updates: SpeedTestDto[] = [];
  const events = {
    publish: jest.fn((event: GatewayEvent) => {
      if (event.type === 'SpeedTestUpdate') {
        updates.push(event.test);
      }
      service.onEvent(event);
    }),
  };
  const service: SpeedTestService = new SpeedTestService(
    backends as never,
    config as never,
    jobs as never,
    proxyPool as never,
    events as never,
    LoggingRepository.create(),
    telemetry as never,
  );

  const reached = async (state: SpeedTestState) => {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const { test } = await service.getStatus();
      if (test?.state === state) {
        return test;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`The test never became ${state}`);
  };

  return { service, configuration, backend, backends, config, jobs, telemetry, events, updates, reached };
};

describe(SpeedTestService.name, () => {
  let proxy: ReturnType<typeof installFakeResticProxy>;
  let current: ReturnType<typeof makeService> | undefined;

  const setUp = (options?: Parameters<typeof makeService>[0]) => {
    current = makeService(options);
    return current;
  };

  const proxyCalls = async (count: number) => {
    while (proxy.calls().length < count) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  beforeEach(() => {
    proxy = installFakeResticProxy();
  });

  afterEach(async () => {
    await current?.service.beforeApplicationShutdown();
    current = undefined;
    proxy.uninstall();
    jest.restoreAllMocks();
  });

  describe('getStatus', () => {
    it('is ready with the connection count backups use now', async () => {
      const { service } = setUp();

      await expect(service.getStatus()).resolves.toEqual({
        available: true,
        blockedBy: null,
        connections: 16,
        test: null,
      });
    });

    it.each([
      ['the account does not have the feature', { features: {} }],
      ['the feature is not a plain yes', { features: { 'speed-test': 'soon' } }],
      ['restic-proxy is missing', { isInstalled: false }],
      ['no FUTO Backups account is connected', { isConnected: false }],
    ])('is unavailable when %s', async (_, options) => {
      const { service } = setUp(options);

      await expect(service.getStatus()).resolves.toMatchObject({ available: false });
      await expect(service.start()).rejects.toThrow('not available');
    });

    it('is unavailable while FUTO Backups cannot be reached', async () => {
      const { service, backend } = setUp();
      jest.spyOn(backend, 'getAuth').mockRejectedValue(new Error('offline'));

      await expect(service.getStatus()).resolves.toMatchObject({ available: false });
    });

    it('stays available when FUTO Backups stops answering', async () => {
      const { service, backend } = setUp();
      await service.getStatus();
      jest.spyOn(backend, 'getAuth').mockRejectedValue(new Error('offline'));

      await expect(service.getStatus()).resolves.toMatchObject({ available: true });
    });

    it('does not carry the feature over to another account', async () => {
      const { service, backend, configuration } = setUp();
      await service.getStatus();
      configuration.accessToken = 'token-of-another-account';
      jest.spyOn(backend, 'getAuth').mockRejectedValue(new Error('offline'));

      await expect(service.getStatus()).resolves.toMatchObject({ available: false });
    });

    it.each([
      [JobName.RepositoryBackup, SpeedTestBlocker.Backup],
      [JobName.RepositoryRestore, SpeedTestBlocker.Restore],
      [JobName.RepositoryRestoreFromPoint, SpeedTestBlocker.Restore],
    ])('reports that %s blocks a test', async (name, blockedBy) => {
      const { service, jobs } = setUp();
      jobs.getActive.mockResolvedValue({ name });

      await expect(service.getStatus()).resolves.toMatchObject({ available: true, blockedBy });
    });

    it('forgets a test another instance stopped reporting', async () => {
      const { service, updates } = setUp();
      await service.start();
      service.onEvent({
        type: 'SpeedTestUpdate',
        test: { ...updates[0], id: 'remote', state: SpeedTestState.Waiting },
      });
      await expect(service.getStatus()).resolves.toMatchObject({ test: { id: 'remote' } });

      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 60 * 1000);

      await expect(service.getStatus()).resolves.toMatchObject({ test: null });
    });
  });

  describe('start', () => {
    it('measures with the current connections and publishes each step', async () => {
      const { service, reached, updates } = setUp();

      await expect(service.start()).resolves.toMatchObject({ state: SpeedTestState.Starting });
      const finished = await reached(SpeedTestState.Finished);

      expect(finished).toMatchObject({
        live: null,
        reason: null,
        upload: { maxBitsPerSecond: 10_000_000_000, stages: [{ connections: 4 }, { connections: 16 }] },
        download: { stages: [{ connections: 4 }, { connections: 16, capped: true }] },
        result: { id: fakeResticProxyResult.id, connections: 16, trigger: SpeedTestTrigger.Manual },
      });
      expect(updates.map(({ state, direction }) => `${state} ${direction}`)).toEqual([
        'starting null',
        'waiting upload',
        'running upload',
        'running upload',
        'running upload',
        'waiting download',
        'running download',
        'running download',
        'running download',
        'finished download',
      ]);
      expect(proxy.calls()).toEqual([
        expect.objectContaining({
          args: ['--connections', '16', '--cancel-on-stdin-close'],
          env: expect.objectContaining({
            RESTIC_PROXY_API_URL: 'https://backups.example/api',
            RESTIC_PROXY_DEFAULT_SESSION_TOKEN: 'session-token',
          }),
        }),
      ]);
    });

    it('runs one test at a time', async () => {
      const { service, reached } = setUp();
      proxy.play('hang');
      await service.start();
      await reached(SpeedTestState.Waiting);

      await expect(service.start()).rejects.toThrow('already running');
      expect(proxy.calls()).toHaveLength(1);
    });

    it('starts only one of two requests that arrive together', async () => {
      const { service } = setUp();
      proxy.play('hang');

      const outcomes = await Promise.allSettled([service.start(), service.start()]);

      expect(outcomes.map(({ status }) => status).toSorted()).toEqual(['fulfilled', 'rejected']);
    });

    it('refuses while another instance runs one', async () => {
      const { service, updates, reached } = setUp();
      await service.start();
      await reached(SpeedTestState.Finished);
      service.onEvent({
        type: 'SpeedTestUpdate',
        test: { ...updates[0], id: 'remote', state: SpeedTestState.Running },
      });

      await expect(service.start()).rejects.toThrow('already running');
    });

    it('starts again after a test ended', async () => {
      const { service, reached } = setUp();
      const first = await service.start();
      await reached(SpeedTestState.Finished);

      const second = await service.start();

      expect(second.id).not.toBe(first.id);
      await reached(SpeedTestState.Finished);
    });

    it.each([
      [JobName.RepositoryBackup, 'a backup', SpeedTestReason.BackupStarted],
      [JobName.RepositoryRestore, 'a restore', SpeedTestReason.RestoreStarted],
    ])('refuses while %s is active', async (name, description, reason) => {
      const { service, jobs, updates } = setUp();
      jobs.getActive.mockResolvedValue({ name });

      await expect(service.start()).rejects.toMatchObject({
        status: 409,
        response: { reason, message: expect.stringContaining(description) },
      });
      expect(proxy.calls()).toEqual([]);
      expect(updates).toEqual([]);

      jobs.getActive.mockResolvedValue(undefined);
      await expect(service.start()).resolves.toMatchObject({ state: SpeedTestState.Starting });
    });

    it('stops a test when a backup starts while it is being set up', async () => {
      const { service, jobs, reached } = setUp();
      jobs.getActive.mockImplementationOnce(() => {
        service.onEvent(jobUpdate(JobName.RepositoryBackup));
        return Promise.resolve(undefined);
      });

      await service.start();

      await expect(reached(SpeedTestState.Cancelled)).resolves.toMatchObject({
        reason: SpeedTestReason.BackupStarted,
      });
      expect(proxy.calls()).toEqual([]);
    });

    it('says that another test is running when it still is a moment later', async () => {
      const { service, reached } = setUp();
      proxy.play('stillQueued');
      await service.start();

      await expect(reached(SpeedTestState.Failed)).resolves.toMatchObject({ reason: SpeedTestReason.AlreadyQueued });
      expect(proxy.calls()).toHaveLength(2);
    });

    it.each([
      SpeedTestReason.Cooldown,
      SpeedTestReason.QueueFull,
      SpeedTestReason.Unavailable,
      SpeedTestReason.NotAllowed,
      SpeedTestReason.Expired,
      SpeedTestReason.Network,
    ])('reports %s', async (reason) => {
      const { service, telemetry, reached } = setUp();
      proxy.play('error', reason);
      await service.start();

      await expect(reached(SpeedTestState.Failed)).resolves.toMatchObject({
        reason,
        message: 'Refused by the fake',
        retryAfterSeconds: 60,
        live: null,
        position: null,
      });
      expect(telemetry.submitStructuredLog).toHaveBeenCalledWith(
        'Speed test failed',
        expect.objectContaining({ reason, trigger: SpeedTestTrigger.Manual }),
      );
      expect(proxy.calls()).toHaveLength(1);
    });

    it('reports a process that dies without a result', async () => {
      const { service, reached } = setUp();
      proxy.play('crash');
      await service.start();

      await expect(reached(SpeedTestState.Failed)).resolves.toMatchObject({ reason: SpeedTestReason.Crashed });
    });
  });

  describe('cancel', () => {
    it('stops the process and gives no reason', async () => {
      const { service, reached } = setUp();
      proxy.play('hang');
      await service.start();
      await reached(SpeedTestState.Waiting);

      await service.cancel();

      await expect(service.getStatus()).resolves.toMatchObject({
        test: { state: SpeedTestState.Cancelled, reason: null, position: null },
      });
      expect(isAlive(proxy.calls()[0].pid)).toBe(false);
    });

    it('tells the other instances, one of which may be running the test', async () => {
      const { service, events } = setUp();

      await service.cancel();

      expect(events.publish).toHaveBeenCalledWith({ type: 'SpeedTestCancel' });
    });

    it('leaves an automatic test alone', async () => {
      const { service } = setUp();
      const automatic = service.runAutomatic();

      await service.cancel();

      await expect(automatic).resolves.toMatchObject({ state: SpeedTestState.Finished });
    });
  });

  describe('when a job starts', () => {
    it.each([
      [JobName.RepositoryBackup, SpeedTestReason.BackupStarted],
      [JobName.RepositoryRestore, SpeedTestReason.RestoreStarted],
      [JobName.RepositoryRestoreFromPoint, SpeedTestReason.RestoreStarted],
    ])('stops the test for %s and says why', async (name, reason) => {
      const { service, telemetry, reached } = setUp();
      proxy.play('hang');
      await service.start();
      await reached(SpeedTestState.Waiting);

      service.onEvent(jobUpdate(name));

      await expect(reached(SpeedTestState.Cancelled)).resolves.toMatchObject({ reason });
      expect(isAlive(proxy.calls()[0].pid)).toBe(false);
      expect(telemetry.submitStructuredLog).not.toHaveBeenCalled();
    });

    it.each([
      ['other jobs', jobUpdate(JobName.RepositorySyncMetrics)],
      ['a backup that ended', jobUpdate(JobName.RepositoryBackup, JobStatus.Complete)],
    ])('ignores %s', async (_, event) => {
      const { service, reached } = setUp();
      proxy.play('hang');
      await service.start();
      await reached(SpeedTestState.Waiting);

      service.onEvent(event);

      expect(isAlive(proxy.calls()[0].pid)).toBe(true);
      await expect(service.getStatus()).resolves.toMatchObject({ test: { state: SpeedTestState.Waiting } });
    });
  });

  describe('runAutomatic', () => {
    it('runs the short version and publishes only its result', async () => {
      const { service, updates } = setUp();

      const finished = await service.runAutomatic();

      expect(finished).toMatchObject({
        state: SpeedTestState.Finished,
        result: { trigger: SpeedTestTrigger.Automatic },
      });
      expect(proxy.calls()[0].args).toContain('--automatic');
      expect(updates).toEqual([finished]);
    });

    it('leaves a manual test on another instance on screen', async () => {
      const { service, updates, reached } = setUp();
      await service.start();
      await reached(SpeedTestState.Finished);
      const remote = { ...updates[0], id: 'remote', state: SpeedTestState.Running };
      service.onEvent({ type: 'SpeedTestUpdate', test: remote });
      const published = updates.length;

      await expect(service.runAutomatic()).resolves.toMatchObject({ state: SpeedTestState.Finished });

      expect(updates).toHaveLength(published);
      await expect(service.getStatus()).resolves.toMatchObject({ test: { id: 'remote' } });
    });

    it('waits its turn behind a manual test', async () => {
      const { service, reached } = setUp();
      proxy.play('hang');
      await service.start();
      await reached(SpeedTestState.Waiting);

      await expect(service.runAutomatic()).resolves.toBeUndefined();
      expect(proxy.calls()).toHaveLength(1);
    });

    it('makes way for a manual test', async () => {
      const { service, reached } = setUp();
      proxy.play('hang');
      const automatic = service.runAutomatic();
      await proxyCalls(1);

      proxy.play('result');
      await service.start();

      await expect(automatic).resolves.toMatchObject({ state: SpeedTestState.Cancelled });
      await reached(SpeedTestState.Finished);
      const [first, second] = proxy.calls();
      expect(isAlive(first.pid)).toBe(false);
      expect(second.args).not.toContain('--automatic');
    });

    it('gives the server time to notice that it made way', async () => {
      const { service, reached } = setUp();
      proxy.play('hang');
      const automatic = service.runAutomatic();
      await proxyCalls(1);

      proxy.play('stillQueued');
      await service.start();
      await proxyCalls(2);
      proxy.play('result');

      await reached(SpeedTestState.Finished);
      expect(proxy.calls()).toHaveLength(3);
      await automatic;
    });

    it('still ends when a backup keeps the manual test from starting', async () => {
      const { service, jobs } = setUp();
      proxy.play('hang');
      const automatic = service.runAutomatic();
      await proxyCalls(1);
      jobs.getActive.mockResolvedValue({ name: JobName.RepositoryBackup });

      await expect(service.start()).rejects.toMatchObject({ status: 409 });

      await expect(automatic).resolves.toMatchObject({ state: SpeedTestState.Cancelled });
    });

    it('makes way for a manual test on another instance', async () => {
      const { service, updates, reached } = setUp();
      await service.start();
      await reached(SpeedTestState.Finished);
      proxy.play('hang');
      const automatic = service.runAutomatic();
      await proxyCalls(2);

      service.onPeerEvent({
        type: 'SpeedTestUpdate',
        test: { ...updates[0], id: 'remote', state: SpeedTestState.Starting },
      });

      await expect(automatic).resolves.toMatchObject({ state: SpeedTestState.Cancelled });
      await expect(service.getStatus()).resolves.toMatchObject({ test: { id: 'remote' } });
    });

    it('keeps track of the manual test when its own start fails late', async () => {
      const { service, jobs, reached } = setUp();
      const blockerOfAutomatic = Promise.withResolvers<{ name: JobName }>();
      jobs.getActive.mockReturnValueOnce(blockerOfAutomatic.promise);
      const automatic = service.runAutomatic();
      proxy.play('hang');
      const manual = service.start();
      await manual;

      blockerOfAutomatic.resolve({ name: JobName.RepositoryBackup });
      await expect(automatic).rejects.toMatchObject({ status: 409 });
      await reached(SpeedTestState.Waiting);
      await service.cancel();

      await expect(service.getStatus()).resolves.toMatchObject({ test: { state: SpeedTestState.Cancelled } });
      expect(isAlive(proxy.calls()[0].pid)).toBe(false);
    });
  });

  it('stops for a backup whose start it was never told about', async () => {
    const { service, jobs, reached } = setUp();
    proxy.play('hang');
    await service.start();
    await reached(SpeedTestState.Waiting);
    await service.reconcile();
    await expect(service.getStatus()).resolves.toMatchObject({ test: { state: SpeedTestState.Waiting } });

    jobs.getActive.mockResolvedValue({ name: JobName.RepositoryBackup });
    await service.reconcile();

    await expect(reached(SpeedTestState.Cancelled)).resolves.toMatchObject({ reason: SpeedTestReason.BackupStarted });
  });

  describe('when the account is unlinked', () => {
    const unlinked = { type: 'BackendDelete', backendId: REPOSITORY_DEFAULT_CLOUD_UUID } as const;

    it('forgets the last test', async () => {
      const { service, reached } = setUp();
      await service.start();
      await reached(SpeedTestState.Finished);

      service.onEvent({ type: 'BackendDelete', backendId: 'local' });
      await expect(service.getStatus()).resolves.toMatchObject({ test: { state: SpeedTestState.Finished } });
      service.onEvent(unlinked);

      await expect(service.getStatus()).resolves.toMatchObject({ test: null });
    });

    it('stops a running test and does not show it', async () => {
      const { service, backends, updates, reached } = setUp();
      proxy.play('hang');
      await service.start();
      await reached(SpeedTestState.Waiting);

      backends.getBackend.mockResolvedValue(undefined);
      service.onEvent(unlinked);
      const shown = updates.length;
      await service.cancel();

      expect(isAlive(proxy.calls()[0].pid)).toBe(false);
      expect(updates).toHaveLength(shown);
      await expect(service.getStatus()).resolves.toMatchObject({ available: false, test: null });
    });

    it('does not show the stopped test to the next account', async () => {
      const { service, updates, reached } = setUp();
      proxy.play('hang');
      await service.start();
      await reached(SpeedTestState.Waiting);

      service.onEvent(unlinked);
      const shown = updates.length;
      await service.cancel();

      expect(updates).toHaveLength(shown);
      await expect(service.getStatus()).resolves.toMatchObject({ available: true, test: null });
    });
  });

  describe('when another account is connected without unlinking the last one', () => {
    const connected = {
      type: 'BackendCreate',
      backend: {
        id: REPOSITORY_DEFAULT_CLOUD_UUID,
        type: BackendType.Yucca,
        description: 'FUTO Backups',
        isOnline: true,
      },
    } as const;

    it('forgets the last test', async () => {
      const { service, reached } = setUp();
      await service.start();
      await reached(SpeedTestState.Finished);

      service.onEvent({ ...connected, backend: { ...connected.backend, id: 'local' } });
      await expect(service.getStatus()).resolves.toMatchObject({ test: { state: SpeedTestState.Finished } });
      service.onEvent(connected);

      await expect(service.getStatus()).resolves.toMatchObject({ test: null });
    });

    it('stops a running test and does not show it', async () => {
      const { service, updates, reached } = setUp();
      proxy.play('hang');
      await service.start();
      await reached(SpeedTestState.Waiting);

      service.onEvent(connected);
      const shown = updates.length;
      await service.cancel();

      expect(isAlive(proxy.calls()[0].pid)).toBe(false);
      expect(updates).toHaveLength(shown);
      await expect(service.getStatus()).resolves.toMatchObject({ available: true, test: null });
    });

    it('stops the automatic test of the last account', async () => {
      const { service } = setUp();
      proxy.play('hang');
      const automatic = service.runAutomatic();
      await proxyCalls(1);

      service.onCloudBackendConnected();

      await expect(automatic).resolves.toMatchObject({ state: SpeedTestState.Cancelled });
    });

    it('stops the automatic test of the last account when another instance signs in', async () => {
      const { service } = setUp();
      proxy.play('hang');
      const automatic = service.runAutomatic();
      await proxyCalls(1);

      service.onPeerEvent(connected);

      await expect(automatic).resolves.toMatchObject({ state: SpeedTestState.Cancelled });
      expect(isAlive(proxy.calls()[0].pid)).toBe(false);
    });

    it('shows the result of the automatic test of the new account', async () => {
      const { service, updates } = setUp();
      const automatic = service.runAutomatic();

      service.onEvent(connected);
      const finished = await automatic;

      expect(updates).toEqual([finished]);
    });

    it('leaves the automatic test of the new account running', async () => {
      const { service } = setUp();
      service.onCloudBackendConnected();
      proxy.play('hang');
      const automatic = service.runAutomatic();
      await proxyCalls(1);

      service.onEvent(connected);
      service.onEvent(jobUpdate(JobName.RepositoryBackup));

      await expect(automatic).resolves.toMatchObject({ reason: SpeedTestReason.BackupStarted });
    });
  });

  it('stops the test and waits for the process on shutdown', async () => {
    const { service, reached, updates } = setUp();
    proxy.play('hang');
    await service.start();
    await reached(SpeedTestState.Waiting);

    await service.beforeApplicationShutdown();

    expect(isAlive(proxy.calls()[0].pid)).toBe(false);
    expect(updates.at(-1)).toMatchObject({ state: SpeedTestState.Cancelled, reason: SpeedTestReason.ShutDown });
    await expect(service.start()).rejects.toMatchObject({ status: 503 });
  });

  describe('results', () => {
    const own = { ...fakeResticProxyResult, connectionId: CONNECTION_ID } as SpeedTestResultDto;
    const elsewhere = { ...own, id: 'other-install', connectionId: '6e6b83c1-3a34-4f4e-8a5e-6f3a3b7b1c11' };

    it('lists only what this installation measured', async () => {
      const { service } = setUp({ results: [elsewhere, own] });

      await expect(service.getResults()).resolves.toEqual({ results: [own] });
    });

    it('has none without an account', async () => {
      const { service } = setUp({ isConnected: false });

      await expect(service.getResults()).resolves.toEqual({ results: [] });
    });

    it('draws a saved result in the requested theme', async () => {
      const { service } = setUp({ results: [own] });

      const image = await service.getImage(own.id, SpeedTestImageTheme.Light);

      expect(image.toString()).toBe(`image of ${own.id} in light`);
    });

    it.each([
      ['an automatic test', { trigger: SpeedTestTrigger.Automatic }],
      ['a test without a download', { download: null }],
    ])('has no image for %s', async (_, changes) => {
      const { service } = setUp({ results: [{ ...own, ...changes }] });

      await expect(service.getImage(own.id, SpeedTestImageTheme.Dark)).rejects.toMatchObject({ status: 400 });
      expect(proxy.calls()).toEqual([]);
    });

    it.each(['missing', elsewhere.id])('does not find %s', async (id) => {
      const { service } = setUp({ results: [own, elsewhere] });

      await expect(service.getImage(id, SpeedTestImageTheme.Dark)).rejects.toMatchObject({ status: 404 });
    });

    it('says when restic-proxy cannot draw it', async () => {
      const { service } = setUp({ results: [own] });
      proxy.play('imageFails');

      await expect(service.getImage(own.id, SpeedTestImageTheme.Dark)).rejects.toMatchObject({ status: 503 });
    });
  });
});
