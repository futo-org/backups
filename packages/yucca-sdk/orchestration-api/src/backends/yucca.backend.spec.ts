import { jest } from '@jest/globals';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { createResticUrl, getAuth, getRepositories, submitStructuredLog, updateRepositorySchedule } =
  await import('@futo-org/backups-api-client');
const { BackendType } = await import('../enum.js');
const { ResticProxy } = await import('../proxy/resticProxy.js');
const { ResticProxyPool } = await import('../proxy/resticProxyPool.js');
const { LoggingRepository } = await import('../repositories/logging.repository.js');
const { CloudSignedOutError } = await import('../utils/errors.js');
const { YuccaBackend } = await import('./yucca.backend.js');

function newBackend(accessToken = 'access-token') {
  return new YuccaBackend({ type: BackendType.Yucca, url: 'https://yucca.test', accessToken });
}

const unauthorized = Object.assign(new Error('Error: 401'), {
  status: 401,
  data: { message: 'Invalid access token' },
});

const hangUntilAborted = () =>
  jest.mocked(getAuth).mockImplementation(
    (options) =>
      new Promise((_, reject) => {
        const signal = options?.signal as AbortSignal;
        if (signal.aborted) {
          reject(signal.reason);
        }
        signal.addEventListener('abort', () => reject(signal.reason));
      }),
  );

describe(YuccaBackend.name, () => {
  const proxy = { createUrl: jest.fn(ResticProxy.prototype.createUrl), address: '127.0.0.1:4000' };

  beforeEach(() => {
    jest.mocked(createResticUrl).mockResolvedValue({ url: 'rest:https://direct.test/repository-id' });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(createResticUrl).mockReset();
    jest.mocked(getAuth).mockReset();
    jest.mocked(getRepositories).mockReset();
    jest.mocked(submitStructuredLog).mockClear();
    proxy.createUrl.mockClear();
  });

  describe('when FUTO Backups rejects the session', () => {
    it('reports the backend signed out and stops calling FUTO Backups with that token', async () => {
      const warn = jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(getRepositories).mockRejectedValue(unauthorized);
      const backend = newBackend('revoked-listing');

      await expect(backend.getRepositories()).rejects.toThrow(CloudSignedOutError);
      await expect(newBackend('revoked-listing').getRepositories()).rejects.toThrow(CloudSignedOutError);
      await expect(backend.getAuth()).rejects.toThrow(CloudSignedOutError);

      expect(backend.isSignedOut()).toBe(true);
      expect(getRepositories).toHaveBeenCalledTimes(1);
      expect(getAuth).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('stops submitting telemetry without logging an error', async () => {
      const error = jest.spyOn(LoggingRepository.prototype, 'error').mockImplementation(() => {});
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(getAuth).mockRejectedValue(unauthorized);
      const backend = newBackend('revoked-telemetry');
      await expect(backend.getAuth()).rejects.toThrow(CloudSignedOutError);

      backend.submitStructuredLog('summary', {});
      await new Promise(setImmediate);

      expect(submitStructuredLog).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });

    it('refuses to hand out a restic endpoint', async () => {
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(getAuth).mockRejectedValue(unauthorized);
      const backend = newBackend('revoked-restic');
      await expect(backend.getAuth()).rejects.toThrow(CloudSignedOutError);

      await expect(backend.getResticEndpoint('repository-id')).rejects.toThrow(CloudSignedOutError);
      expect(createResticUrl).not.toHaveBeenCalled();
    });

    it('treats a fresh access token as signed in', async () => {
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(getAuth).mockRejectedValueOnce(unauthorized);
      await expect(newBackend('revoked-relogin').getAuth()).rejects.toThrow(CloudSignedOutError);

      jest.mocked(getAuth).mockResolvedValue({ email: 'user@example.com' } as never);
      const backend = newBackend('fresh-relogin');

      expect(backend.isSignedOut()).toBe(false);
      await expect(backend.getAuth()).resolves.toEqual({ email: 'user@example.com' });
    });

    it('keeps the session on other failures', async () => {
      jest.mocked(getRepositories).mockRejectedValue(Object.assign(new Error('Error: 503'), { status: 503 }));
      const backend = newBackend('unavailable');

      await expect(backend.getRepositories()).rejects.toMatchObject({ status: 503 });
      expect(backend.isSignedOut()).toBe(false);
    });
  });

  describe('reportSchedule', () => {
    it('sends the schedule for the remote repository', async () => {
      const schedule = { schedules: [{ cron: '0 3 * * *', timezone: 'Europe/Paris' }], paused: false };

      await newBackend('scheduled').reportSchedule('remote-id', schedule);

      expect(updateRepositorySchedule).toHaveBeenCalledWith(
        'remote-id',
        schedule,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it('fails once FUTO Backups rejects the session', async () => {
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(updateRepositorySchedule).mockRejectedValueOnce(unauthorized);

      await expect(
        newBackend('revoked-schedule').reportSchedule('remote-id', { schedules: [], paused: false }),
      ).rejects.toThrow(CloudSignedOutError);
    });
  });

  describe('verifySession', () => {
    it('fails once FUTO Backups rejects the session', async () => {
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(getAuth).mockRejectedValue(unauthorized);

      await expect(newBackend('revoked-verify').verifySession()).rejects.toThrow(CloudSignedOutError);
    });

    it('lets the caller carry on when FUTO Backups is unreachable', async () => {
      jest.mocked(getAuth).mockRejectedValue(new TypeError('fetch failed'));

      await expect(newBackend('unreachable-verify').verifySession()).resolves.toBeUndefined();
    });

    it('stops waiting when the job is cancelled', async () => {
      hangUntilAborted();
      const job = new AbortController();
      const cancelled = new Error('cancelled');

      const verifying = newBackend('cancelled-verify').verifySession(job.signal);
      job.abort(cancelled);

      await expect(verifying).rejects.toBe(cancelled);
    });

    it('carries on when FUTO Backups does not answer in time', async () => {
      hangUntilAborted();
      const timeout = new AbortController();
      jest.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);

      const verifying = newBackend('slow-verify').verifySession(new AbortController().signal);
      timeout.abort(new DOMException('timed out', 'TimeoutError'));

      await expect(verifying).resolves.toBeUndefined();
    });
  });

  describe('getResticEndpoint', () => {
    it('returns a proxy URL when the proxy is available', async () => {
      jest.spyOn(ResticProxyPool.prototype, 'isAvailable').mockResolvedValue(true);
      const getProxy = jest
        .spyOn(ResticProxyPool.prototype, 'getProxy')
        .mockResolvedValue(proxy as unknown as ResticProxy);

      await expect(newBackend().getResticEndpoint('repository-id')).resolves.toEqual(
        'rest:http://repository-id:access-token@127.0.0.1:4000',
      );

      expect(getProxy).toHaveBeenCalledWith('https://yucca.test/api');
      expect(proxy.createUrl).toHaveBeenCalledWith('repository-id', 'access-token');
      expect(createResticUrl).not.toHaveBeenCalled();
    });

    it('falls back to a direct URL and warns when the proxy fails to start', async () => {
      const failure = new Error('restic-proxy did not report an address');
      jest.spyOn(ResticProxyPool.prototype, 'isAvailable').mockResolvedValue(true);
      jest.spyOn(ResticProxyPool.prototype, 'getProxy').mockRejectedValue(failure);
      const warn = jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});

      await expect(newBackend().getResticEndpoint('repository-id')).resolves.toEqual(
        'rest:https://direct.test/repository-id',
      );

      expect(createResticUrl).toHaveBeenCalledWith(
        'repository-id',
        expect.objectContaining({ baseUrl: 'https://yucca.test' }),
      );
      expect(warn).toHaveBeenCalledWith('Falling back to a direct restic URL', failure);
    });

    it('uses a direct URL without asking for a proxy when the proxy is unavailable', async () => {
      jest.spyOn(ResticProxyPool.prototype, 'isAvailable').mockResolvedValue(false);
      const getProxy = jest.spyOn(ResticProxyPool.prototype, 'getProxy');

      await expect(newBackend().getResticEndpoint('repository-id')).resolves.toEqual(
        'rest:https://direct.test/repository-id',
      );

      expect(createResticUrl).toHaveBeenCalledWith(
        'repository-id',
        expect.objectContaining({ baseUrl: 'https://yucca.test' }),
      );
      expect(getProxy).not.toHaveBeenCalled();
    });
  });

  describe('getTrafficCounter', () => {
    it("reads the repository's traffic from the running proxy", async () => {
      const traffic = { uploadedBytes: 42, downloadedBytes: 7 };
      const getTraffic = jest.fn(() => traffic);
      const findProxy = jest
        .spyOn(ResticProxyPool.prototype, 'findProxy')
        .mockResolvedValue({ getTraffic } as unknown as ResticProxy);

      const counter = await newBackend().getTrafficCounter('repository-id');

      expect(findProxy).toHaveBeenCalledWith('https://yucca.test/api');
      expect(counter?.()).toBe(traffic);
      expect(getTraffic).toHaveBeenCalledWith('repository-id');
    });

    it('has no counter when restic talks to the backend directly', async () => {
      jest.spyOn(ResticProxyPool.prototype, 'findProxy').mockResolvedValue(undefined);

      await expect(newBackend().getTrafficCounter('repository-id')).resolves.toBeUndefined();
    });
  });
});
