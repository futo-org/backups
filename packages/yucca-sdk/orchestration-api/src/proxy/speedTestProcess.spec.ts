import { jest } from '@jest/globals';
import { installFakeResticProxy, isAlive } from '../../test/fakeResticProxy.js';
import { SpeedTestImageTheme, SpeedTestReason, SpeedTestTrigger } from '../enum.js';
import { applyClientHeaders } from '../utils/clientHeaders.js';
import { renderSpeedTestImage, runSpeedTest, SpeedTestError, type SpeedTestProgress } from './speedTestProcess.js';

const start = ({ trigger = SpeedTestTrigger.Manual } = {}) => {
  const controller = new AbortController();
  const progress: SpeedTestProgress[] = [];
  const progressing = Promise.withResolvers<void>();
  const running = runSpeedTest({
    apiUrl: 'https://backups.test/api',
    sessionToken: 'session-token',
    connections: 16,
    trigger,
    signal: controller.signal,
    onProgress: (message) => {
      progress.push(message);
      progressing.resolve();
    },
  });

  return { running, progress, progressing: progressing.promise, controller };
};

const waitUntil = async (isReady: () => boolean) => {
  while (!isReady()) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

describe('restic-proxy speed tests', () => {
  let proxy: ReturnType<typeof installFakeResticProxy>;

  beforeEach(() => {
    proxy = installFakeResticProxy();
    applyClientHeaders({ app: 'immich', version: '2.4.0' });
  });

  afterEach(() => {
    jest.useRealTimers();
    applyClientHeaders(undefined);
    proxy.uninstall();
  });

  describe(runSpeedTest.name, () => {
    it('reports progress in order and resolves with the saved result', async () => {
      proxy.play('result');

      const { running, progress } = start();

      await expect(running).resolves.toMatchObject({
        trigger: SpeedTestTrigger.Manual,
        connections: 16,
        download: { maxBitsPerSecond: 10_000_000_000 },
      });
      expect(progress.map(({ type, direction }) => `${direction} ${type}`)).toEqual([
        'upload waiting',
        'upload running',
        'upload stage',
        'upload stage',
        'download waiting',
        'download running',
        'download stage',
        'download stage',
      ]);
    });

    it('passes the session in the environment, never in the arguments', async () => {
      proxy.play('result');

      await start().running;

      const [{ args, env }] = proxy.calls();
      expect(args).toEqual(['--connections', '16', '--cancel-on-stdin-close']);
      expect(env).toMatchObject({
        RESTIC_PROXY_API_URL: 'https://backups.test/api',
        RESTIC_PROXY_DEFAULT_SESSION_TOKEN: 'session-token',
        RESTIC_PROXY_PORT: '0',
      });
      expect(env.RESTIC_PROXY_HEADERS).toContain('x-host-app:immich,x-host-version:2.4.0');
      expect(env.RESTIC_PROXY_HEADERS).toContain('x-sdk-version:');
    });

    it('asks for the short version when the test is automatic', async () => {
      proxy.play('result');

      await expect(start({ trigger: SpeedTestTrigger.Automatic }).running).resolves.toMatchObject({
        trigger: SpeedTestTrigger.Automatic,
      });
      expect(proxy.calls()[0].args).toContain('--automatic');
    });

    it('skips lines it cannot read', async () => {
      proxy.play('malformed');

      const { running, progress } = start();

      await expect(running).resolves.toMatchObject({ connections: 16 });
      expect(progress).toHaveLength(8);
    });

    it.each([
      SpeedTestReason.AlreadyQueued,
      SpeedTestReason.Cooldown,
      SpeedTestReason.QueueFull,
      SpeedTestReason.NotNeeded,
      SpeedTestReason.Unavailable,
      SpeedTestReason.NotAllowed,
      SpeedTestReason.Expired,
      SpeedTestReason.Network,
    ])('rejects with the reason %s', async (reason) => {
      proxy.play('error', reason);

      await expect(start().running).rejects.toMatchObject({
        reason,
        message: 'Refused by the fake',
        retryAfterSeconds: 60,
      });
    });

    it('keeps the message of a reason it does not know', async () => {
      proxy.play('error', 'solar_flare');

      await expect(start().running).rejects.toMatchObject({
        reason: SpeedTestReason.Unknown,
        message: 'Refused by the fake',
      });
    });

    it('reports a process that dies without a result', async () => {
      proxy.play('crash');

      await expect(start().running).rejects.toMatchObject({
        reason: SpeedTestReason.Crashed,
        message: expect.stringContaining('(2)'),
      });
    });

    it('reports a binary that cannot be run', async () => {
      process.env.PATH = '/nonexistent';

      await expect(start().running).rejects.toMatchObject({ reason: SpeedTestReason.Crashed });
    });

    it.each(['old', 'stubborn'])('stops an %s binary that never says it started', async (scenario) => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      proxy.play(scenario);
      const { running } = start();
      const rejection = expect(running).rejects.toMatchObject({ reason: SpeedTestReason.UpdateNeeded });
      await waitUntil(() => proxy.calls().length > 0);
      const [{ pid }] = proxy.calls();

      jest.advanceTimersByTime(9999);
      expect(isAlive(pid)).toBe(true);
      jest.advanceTimersByTime(1);
      jest.advanceTimersByTime(3000);

      await rejection;
      expect(isAlive(pid)).toBe(false);
    });

    it('kills a process that stays after its result', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      proxy.play('lingerAfterResult');
      const { running, progress } = start();
      const isWaitingForExit = () => progress.length === 8 && jest.getTimerCount() === 1;
      await waitUntil(isWaitingForExit);

      jest.advanceTimersByTime(3000);

      await expect(running).resolves.toMatchObject({ connections: 16 });
      expect(isAlive(proxy.calls()[0].pid)).toBe(false);
    });

    it('stops the process and rejects with the reason it was aborted for', async () => {
      proxy.play('hang');
      const { running, progress, progressing, controller } = start();
      await progressing;

      controller.abort(new Error('a backup started'));

      await expect(running).rejects.toThrow('a backup started');
      expect(progress).toEqual([{ type: 'waiting', direction: 'upload', position: 3, estimatedWaitSeconds: 70 }]);
      expect(isAlive(proxy.calls()[0].pid)).toBe(false);
    });

    it('starts nothing once aborted', async () => {
      const controller = new AbortController();
      controller.abort(new Error('too late'));

      await expect(
        runSpeedTest({
          apiUrl: 'https://backups.test/api',
          sessionToken: 'session-token',
          connections: 16,
          trigger: SpeedTestTrigger.Manual,
          signal: controller.signal,
          onProgress: () => {},
        }),
      ).rejects.toThrow('too late');
      expect(proxy.calls()).toEqual([]);
    });
  });

  describe(renderSpeedTestImage.name, () => {
    const result = { id: 'result-1', download: {} } as never;

    it.each([SpeedTestImageTheme.Dark, SpeedTestImageTheme.Light])('pipes the result through in %s', async (theme) => {
      const image = await renderSpeedTestImage(result, theme);

      expect(image.toString()).toBe(`image of result-1 in ${theme}`);
      expect(proxy.calls()[0]).toMatchObject({ command: 'speed-test-image', args: ['--theme', theme] });
      expect(proxy.calls()[0].env).not.toHaveProperty('RESTIC_PROXY_DEFAULT_SESSION_TOKEN');
    });

    it('rejects when the process refuses the result', async () => {
      await expect(
        renderSpeedTestImage({ id: 'result-1', download: null } as never, SpeedTestImageTheme.Dark),
      ).rejects.toThrow('(1)');
    });

    it('rejects when the binary is missing', async () => {
      process.env.PATH = '/nonexistent';

      await expect(renderSpeedTestImage(result, SpeedTestImageTheme.Dark)).rejects.toBeInstanceOf(SpeedTestError);
    });
  });
});
