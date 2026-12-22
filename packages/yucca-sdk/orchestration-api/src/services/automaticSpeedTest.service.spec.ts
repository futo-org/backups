import { jest } from '@jest/globals';
import { SpeedTestReason, SpeedTestState } from '../enum.js';
import { AutomaticSpeedTestProgress } from '../repositories/config.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { AutomaticSpeedTestService } from './automaticSpeedTest.service.js';

const NOW = new Date('2026-12-22T10:00:00.000Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

type Outcome = { state: SpeedTestState; reason: SpeedTestReason | null };

const finished: Outcome = { state: SpeedTestState.Finished, reason: null };
const failed = (reason: SpeedTestReason): Outcome => ({ state: SpeedTestState.Failed, reason });
const cancelled = (reason: SpeedTestReason): Outcome => ({ state: SpeedTestState.Cancelled, reason });

const inHours = (hours: number): AutomaticSpeedTestProgress => ({
  isDone: false,
  notBefore: new Date(Date.now() + hours * HOUR).toISOString(),
});

const makeService = ({
  progress,
  isConnected = true,
  hasTelemetry = true,
  hasLock = true,
  isAvailable = true,
  bytesPerSec,
  outcome = finished,
}: {
  progress?: AutomaticSpeedTestProgress;
  isConnected?: boolean;
  hasTelemetry?: boolean;
  hasLock?: boolean;
  isAvailable?: boolean;
  bytesPerSec?: number;
  outcome?: Outcome;
} = {}) => {
  const state = { progress, isConnected, hasTelemetry, hasLock, isAvailable, bytesPerSec, outcome };
  const config = {
    getAutomaticSpeedTest: jest.fn(() => Promise.resolve(state.progress)),
    setAutomaticSpeedTest: jest.fn((next: AutomaticSpeedTestProgress) => {
      state.progress = next;
      return Promise.resolve();
    }),
    hasTelemetry: jest.fn(() => Promise.resolve(state.hasTelemetry)),
  };
  const backends = { getBackend: jest.fn(() => Promise.resolve(state.isConnected ? {} : undefined)) };
  const moduleConfig = {
    hasLock: jest.fn(() => state.hasLock),
    get: jest.fn(() => ({ throttle: state.bytesPerSec ? { bytesPerSec: state.bytesPerSec } : undefined })),
  };
  const speedTests = {
    isAvailable: jest.fn(() => Promise.resolve(state.isAvailable)),
    runAutomatic: jest.fn(() => Promise.resolve(state.outcome as Outcome | undefined)),
    beforeApplicationShutdown: jest.fn(() => Promise.resolve()),
  };
  const service = new AutomaticSpeedTestService(
    config as never,
    backends as never,
    moduleConfig as never,
    speedTests as never,
    LoggingRepository.create(),
  );

  return { service, state, config, speedTests };
};

describe(AutomaticSpeedTestService.name, () => {
  let current: ReturnType<typeof makeService> | undefined;

  const setUp = async (options?: Parameters<typeof makeService>[0]) => {
    current = makeService(options);
    await current.service.bootstrap();
    return current;
  };

  const setUpAsking = async () => {
    const availability = Promise.withResolvers<boolean>();
    const world = await setUp({ progress: { isDone: false } });
    world.speedTests.isAvailable.mockReturnValue(availability.promise);
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(world.speedTests.isAvailable).toHaveBeenCalledTimes(1);
    return { ...world, availability };
  };

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(async () => {
    await current?.service.beforeApplicationShutdown();
    current = undefined;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('a new installation', () => {
    it('tests as soon as the account is connected', async () => {
      const { service, state, speedTests } = await setUp({ isConnected: false });
      expect(state.progress).toEqual({ isDone: false });

      await jest.advanceTimersByTimeAsync(2 * HOUR);
      expect(speedTests.runAutomatic).not.toHaveBeenCalled();

      state.isConnected = true;
      service.onCloudBackendConnected();
      await jest.advanceTimersByTimeAsync(0);

      expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
      expect(state.progress).toEqual({ isDone: true });
    });

    it('waits for telemetry to be accepted', async () => {
      const { service, state, speedTests } = await setUp({ isConnected: false, hasTelemetry: false });
      state.isConnected = true;
      service.onCloudBackendConnected();
      await jest.advanceTimersByTimeAsync(48 * HOUR);
      expect(speedTests.runAutomatic).not.toHaveBeenCalled();

      state.hasTelemetry = true;
      await jest.advanceTimersByTimeAsync(MINUTE);

      expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps a single timer when the application is bootstrapped again', async () => {
    const { service, config } = await setUp({ isConnected: false });
    await service.bootstrap();
    expect(jest.getTimerCount()).toBe(1);

    config.getAutomaticSpeedTest.mockResolvedValue({ isDone: true });
    await service.bootstrap();

    expect(jest.getTimerCount()).toBe(0);
  });

  describe('while it asks whether speed tests are available', () => {
    it('leaves the test to another instance that takes the lock', async () => {
      const { state, config, speedTests, availability } = await setUpAsking();

      state.hasLock = false;
      availability.resolve(true);
      await jest.advanceTimersByTimeAsync(0);

      expect(speedTests.runAutomatic).not.toHaveBeenCalled();
      expect(config.setAutomaticSpeedTest).not.toHaveBeenCalled();
    });

    it('puts the test off when an upload limit is set', async () => {
      const { state, speedTests, availability } = await setUpAsking();

      state.bytesPerSec = 1000;
      availability.resolve(true);
      await jest.advanceTimersByTimeAsync(0);

      expect(speedTests.runAutomatic).not.toHaveBeenCalled();
      expect(state.progress).toEqual(inHours(4.5));
    });
  });

  describe('an existing installation', () => {
    it.each([
      [0.01, 0.24],
      [0.5, 12],
      [0.99, 23.76],
    ])('with a draw of %s tests %s hours after updating', async (draw, hours) => {
      jest.spyOn(Math, 'random').mockReturnValue(draw);
      const { state, speedTests } = await setUp();
      expect(state.progress).toEqual(inHours(hours));

      await jest.advanceTimersByTimeAsync(hours * HOUR - 1);
      expect(speedTests.runAutomatic).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
    });

    it('keeps its time when it restarts', async () => {
      const progress = inHours(5);
      const { config, speedTests } = await setUp({ progress });

      expect(config.setAutomaticSpeedTest).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(5 * HOUR);
      expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
    });
  });

  it('never runs again once it is done', async () => {
    const { service, speedTests } = await setUp({ progress: { isDone: true } });

    service.onCloudBackendConnected();
    await jest.advanceTimersByTimeAsync(72 * HOUR);

    expect(speedTests.runAutomatic).not.toHaveBeenCalled();
  });

  it('is done when the server already has a result', async () => {
    const { state, speedTests } = await setUp({
      progress: { isDone: false },
      outcome: failed(SpeedTestReason.NotNeeded),
    });

    await jest.advanceTimersByTimeAsync(72 * HOUR);

    expect(state.progress).toEqual({ isDone: true });
    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
  });

  it.each([
    failed(SpeedTestReason.QueueFull),
    failed(SpeedTestReason.Network),
    failed(SpeedTestReason.UpdateNeeded),
    failed(SpeedTestReason.Crashed),
    cancelled(SpeedTestReason.BackupStarted),
    cancelled(SpeedTestReason.RestoreStarted),
  ])('tries again a few hours after $state with $reason', async (outcome) => {
    const { state, speedTests } = await setUp({ progress: { isDone: false }, outcome });

    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
    expect(state.progress).toEqual(inHours(4.5));

    state.outcome = finished;
    await jest.advanceTimersByTimeAsync(4.5 * HOUR - MINUTE);
    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(2);
    expect(state.progress).toEqual({ isDone: true });
  });

  it('tries again a few hours after a backup or restore kept it from starting', async () => {
    const { state, speedTests } = await setUp({ progress: { isDone: false } });
    speedTests.runAutomatic.mockRejectedValueOnce(new Error('A speed test cannot run while a backup is queued'));

    await jest.advanceTimersByTimeAsync(MINUTE);

    expect(state.progress).toEqual(inHours(4.5));
  });

  it('leaves the connection alone while an upload limit is set', async () => {
    const { state, speedTests } = await setUp({ progress: { isDone: false }, bytesPerSec: 1_000_000 });

    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(state.progress).toEqual(inHours(4.5));
    await jest.advanceTimersByTimeAsync(24 * HOUR);
    expect(speedTests.runAutomatic).not.toHaveBeenCalled();

    state.bytesPerSec = undefined;
    await jest.advanceTimersByTimeAsync(5 * HOUR);
    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
  });

  it('spreads over a day when tests are not available yet', async () => {
    const { state, speedTests } = await setUp({ progress: { isDone: false }, isAvailable: false });

    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(state.progress).toEqual(inHours(12));
    expect(speedTests.runAutomatic).not.toHaveBeenCalled();

    state.isAvailable = true;
    await jest.advanceTimersByTimeAsync(12 * HOUR - MINUTE);
    expect(speedTests.runAutomatic).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
  });

  it('only runs on the instance that holds the lock', async () => {
    const { state, speedTests } = await setUp({ progress: { isDone: false }, hasLock: false });

    await jest.advanceTimersByTimeAsync(HOUR);
    expect(speedTests.runAutomatic).not.toHaveBeenCalled();

    state.hasLock = true;
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
  });

  it('does not start a second test while one runs', async () => {
    const running = Promise.withResolvers<Outcome>();
    const { service, speedTests } = await setUp({ progress: { isDone: false } });
    speedTests.runAutomatic.mockReturnValue(running.promise);

    await jest.advanceTimersByTimeAsync(10 * MINUTE);
    service.onCloudBackendConnected();
    await jest.advanceTimersByTimeAsync(0);

    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
    running.resolve(finished);
  });

  it('runs again after a restart that interrupted it', async () => {
    const running = Promise.withResolvers<Outcome>();
    const { service, state, speedTests } = await setUp({ progress: { isDone: false } });
    speedTests.runAutomatic.mockReturnValue(running.promise);
    await jest.advanceTimersByTimeAsync(MINUTE);
    speedTests.beforeApplicationShutdown.mockImplementation(() => {
      running.resolve(cancelled(SpeedTestReason.ShutDown));
      return Promise.resolve();
    });

    await service.beforeApplicationShutdown();
    await jest.advanceTimersByTimeAsync(HOUR);
    expect(speedTests.runAutomatic).toHaveBeenCalledTimes(1);
    expect(state.progress).toEqual({ isDone: false });

    const restarted = await setUp({ progress: state.progress });
    await jest.advanceTimersByTimeAsync(MINUTE);

    expect(restarted.speedTests.runAutomatic).toHaveBeenCalledTimes(1);
    expect(restarted.state.progress).toEqual({ isDone: true });
  });

  it('does not hold up a shutdown while FUTO Backups is slow to answer', async () => {
    const availability = Promise.withResolvers<boolean>();
    const { service, state, speedTests } = await setUp({ progress: { isDone: false } });
    speedTests.isAvailable.mockReturnValue(availability.promise);
    await jest.advanceTimersByTimeAsync(MINUTE);

    await service.beforeApplicationShutdown();
    speedTests.runAutomatic.mockRejectedValue(new Error('The server is shutting down'));
    availability.resolve(true);
    await jest.advanceTimersByTimeAsync(0);

    expect(state.progress).toEqual({ isDone: false });
  });

  it.each([
    ['a failure does not undo what the next leader saved', true, failed(SpeedTestReason.Network)],
    ['a result is still saved', false, finished],
  ])('after losing the lock %s', async (_, isDone, outcome) => {
    const running = Promise.withResolvers<Outcome>();
    const { state, speedTests } = await setUp({ progress: { isDone: false } });
    speedTests.runAutomatic.mockReturnValue(running.promise);
    await jest.advanceTimersByTimeAsync(MINUTE);

    state.hasLock = false;
    state.progress = { isDone };
    running.resolve(outcome);
    await jest.advanceTimersByTimeAsync(0);

    expect(state.progress).toEqual({ isDone: true });
  });
});
