import { jest } from '@jest/globals';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { adoptRepositories, getAuth, oidcDeviceAuthorize, oidcDeviceIdentity, oidcDeviceToken } =
  await import('@futo-org/backups-api-client');
const { yuccaWellKnown } = await import('../wellKnown.js');
const { AuthService } = await import('./auth.service.js');
const { REPOSITORY_DEFAULT_CLOUD_UUID } = await import('../const.js');
const { LoggingRepository } = await import('../repositories/logging.repository.js');

const cloud = { type: 'yucca', accessToken: 'yucca-token', userId: 'owner' };
const requestOptions = { baseUrl: 'https://backups.test' };

const installationId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

type InstanceConfig = { immichIntegration: boolean; externalBaseUrl?: string };

const immichInstance: InstanceConfig = { immichIntegration: true, externalBaseUrl: 'https://photos.example' };

type LocalRepository = { backendId: string; remoteId: string };

const makeService = (
  configuration?: typeof cloud,
  requireSession = true,
  instance = immichInstance,
  repositories: LocalRepository[] = [],
) => {
  const backend = { updateBackend: jest.fn(() => Promise.resolve()) };
  const config = {
    getInstallationId: jest.fn(() => Promise.resolve(installationId)),
    setStrandedRepositoryCount: jest.fn(() => Promise.resolve()),
  };
  const events = { publish: jest.fn() };
  const jobs = { hasRunning: jest.fn(() => Promise.resolve(false)) };
  const moduleConfig = { get: jest.fn(() => instance) };
  const session = {
    cloudConfiguration: jest.fn(() => Promise.resolve(configuration)),
    isRequired: jest.fn(() => requireSession),
    issue: jest.fn(() => Promise.resolve('local-session-token')),
  };

  const service = new AuthService(
    config as never,
    backend as never,
    moduleConfig as never,
    events as never,
    { submitStructuredLog: jest.fn() } as never,
    { getAll: jest.fn(() => Promise.resolve(repositories)) } as never,
    session as never,
    { emit: jest.fn() } as never,
    jobs as never,
  );

  return { service, backend, config, events, jobs };
};

const sessionOf = (options: unknown) => (options as { headers: { cookie: string } }).headers.cookie;

const settle = async () => {
  for (let tick = 0; tick < 20; tick++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

const approveRelink = () =>
  jest
    .mocked(oidcDeviceToken)
    .mockResolvedValue({ status: 'SUCCESS', accessToken: 'new-token', userId: 'owner' } as never);

describe(AuthService.name, () => {
  beforeEach(() => {
    jest.spyOn(yuccaWellKnown, 'getBaseUrl').mockResolvedValue(requestOptions.baseUrl);
    jest.mocked(getAuth).mockResolvedValue({ connectionId: null } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(oidcDeviceAuthorize).mockReset();
    jest.mocked(oidcDeviceIdentity).mockReset();
    jest.mocked(oidcDeviceToken).mockReset();
    jest.mocked(adoptRepositories).mockReset();
    jest.mocked(getAuth).mockReset();
  });

  describe('authorize', () => {
    it('returns the login started on the FUTO Backups API', async () => {
      const start = {
        deviceCode: 'device-code',
        userCode: 'ABCD',
        verificationUri: 'https://idp.test',
        expiresIn: 300,
      };
      jest.mocked(oidcDeviceAuthorize).mockResolvedValue(start as never);
      const { service } = makeService();

      await expect(service.connectDeviceAuthorize()).resolves.toEqual(start);
      expect(oidcDeviceAuthorize).toHaveBeenCalledWith(requestOptions);
    });

    it('reports an unreachable FUTO Backups API as a bad gateway', async () => {
      jest.mocked(oidcDeviceAuthorize).mockRejectedValue(new Error('unreachable'));
      const { service } = makeService();

      await expect(service.connectDeviceAuthorize()).rejects.toMatchObject({
        status: 502,
        response: expect.objectContaining({ reason: 'UNKNOWN' }),
      });
    });

    it('reports a missing well-known as a bad gateway', async () => {
      jest.spyOn(yuccaWellKnown, 'getBaseUrl').mockRejectedValue(new Error('no well-known'));
      const { service } = makeService();

      await expect(service.connectDeviceAuthorize()).rejects.toMatchObject({ status: 502 });
      expect(oidcDeviceAuthorize).not.toHaveBeenCalled();
    });

    it('refuses a sign in before the instance is connected', async () => {
      const { service } = makeService();

      await expect(service.sessionDeviceAuthorize()).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({ reason: 'NOT_CONNECTED' }),
      });
      expect(oidcDeviceAuthorize).not.toHaveBeenCalled();
    });
  });

  describe('re-link', () => {
    const cloudRepositories = [
      { backendId: REPOSITORY_DEFAULT_CLOUD_UUID, remoteId: '5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f' },
      { backendId: REPOSITORY_DEFAULT_CLOUD_UUID, remoteId: '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f' },
      { backendId: 'local-backend', remoteId: 'local-repo' },
      { backendId: REPOSITORY_DEFAULT_CLOUD_UUID, remoteId: 'not-a-uuid' },
    ];

    beforeEach(() => {
      jest.mocked(getAuth).mockImplementation(((options: unknown) =>
        Promise.resolve({
          connectionId: sessionOf(options).includes('new-token') ? 'current' : 'previous',
        })) as never);
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 302 }));
    });

    it('sends the previous connection and the backups of this instance with every poll', async () => {
      jest.mocked(oidcDeviceToken).mockResolvedValue({ status: 'PENDING' } as never);
      const { service } = makeService(cloud, true, immichInstance, cloudRepositories);

      await service.connectDeviceToken({ deviceCode: 'device-code' });
      await service.connectDeviceToken({ deviceCode: 'device-code' });

      expect(oidcDeviceToken).toHaveBeenCalledTimes(2);
      expect(oidcDeviceToken).toHaveBeenLastCalledWith(
        expect.objectContaining({
          connectionId: 'previous',
          repositoryIds: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f', '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f'],
        }),
        requestOptions,
      );
      expect(getAuth).toHaveBeenCalledTimes(1);
    });

    it('signs in without a previous connection once the stored session is rejected', async () => {
      jest.mocked(getAuth).mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));
      jest.mocked(oidcDeviceToken).mockResolvedValue({ status: 'PENDING' } as never);
      const { service } = makeService(cloud, true, immichInstance, cloudRepositories);

      await service.connectDeviceToken({ deviceCode: 'device-code' });

      expect(oidcDeviceToken).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: undefined,
          repositoryIds: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f', '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f'],
        }),
        requestOptions,
      );
    });

    it('does not try to revoke a replaced session FUTO Backups already rejected', async () => {
      jest
        .mocked(getAuth)
        .mockImplementation(((options: unknown) =>
          sessionOf(options).includes('new-token')
            ? Promise.resolve({ connectionId: 'current' })
            : Promise.reject(Object.assign(new Error('Unauthorized'), { status: 401 }))) as never);
      approveRelink();
      jest.mocked(adoptRepositories).mockResolvedValue({ adopted: [], skipped: [] } as never);
      const { service } = makeService(cloud, true, immichInstance, cloudRepositories);

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toMatchObject({
        status: 'SUCCESS',
      });
      await settle();
      expect(fetch).not.toHaveBeenCalled();
    });

    it('revokes the replaced session after a successful re-link', async () => {
      approveRelink();
      jest
        .mocked(adoptRepositories)
        .mockResolvedValue({
          adopted: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f', '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f'],
          skipped: [],
        } as never);
      const { service } = makeService(cloud, true, immichInstance, cloudRepositories);

      await service.connectDeviceToken({ deviceCode: 'device-code' });
      await settle();

      expect(fetch).toHaveBeenCalledWith(`${requestOptions.baseUrl}/api/auth/logout`, {
        headers: { cookie: 'yucca-access-token=yucca-token' },
        redirect: 'manual',
        signal: expect.any(AbortSignal),
      });
    });

    it('reports success without waiting for a stalled revocation', async () => {
      approveRelink();
      jest.mocked(fetch).mockReturnValue(new Promise(() => {}));
      jest
        .mocked(adoptRepositories)
        .mockResolvedValue({
          adopted: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f', '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f'],
          skipped: [],
        } as never);
      const { service } = makeService(cloud, true, immichInstance, cloudRepositories);

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toMatchObject({
        status: 'SUCCESS',
      });
      await settle();
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('waits for running jobs to finish before revoking the replaced session', async () => {
      jest.useFakeTimers({ doNotFake: ['setImmediate'] });
      try {
        approveRelink();
        jest
          .mocked(adoptRepositories)
          .mockResolvedValue({
            adopted: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f', '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f'],
            skipped: [],
          } as never);
        const { service, jobs } = makeService(cloud, true, immichInstance, cloudRepositories);
        jobs.hasRunning.mockResolvedValueOnce(true);

        await service.connectDeviceToken({ deviceCode: 'device-code' });
        await settle();
        expect(fetch).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(30_000);
        await settle();
        expect(fetch).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('clears the warning once every backup is on the connection', async () => {
      approveRelink();
      jest
        .mocked(adoptRepositories)
        .mockResolvedValue({
          adopted: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f', '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f'],
          skipped: [],
        } as never);
      const { service, config } = makeService(cloud, true, immichInstance, cloudRepositories);

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'SUCCESS',
        accessToken: 'local-session-token',
        backendId: REPOSITORY_DEFAULT_CLOUD_UUID,
        strandedRepositoryCount: undefined,
      });
      expect(adoptRepositories).toHaveBeenCalledWith(
        'current',
        { repositoryIds: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f', '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f'] },
        expect.objectContaining({ headers: { cookie: 'yucca-access-token=new-token' } }),
      );
      expect(config.setStrandedRepositoryCount).toHaveBeenCalledWith(0);
    });

    it('warns about every backup when adoption fails instead of reporting a silent success', async () => {
      approveRelink();
      const warn = jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(adoptRepositories).mockRejectedValue(new Error('Bad Gateway'));
      const { service, config, events } = makeService(cloud, true, immichInstance, cloudRepositories);

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toMatchObject({
        status: 'SUCCESS',
        strandedRepositoryCount: 2,
      });
      expect(config.setStrandedRepositoryCount).toHaveBeenCalledWith(2);
      expect(events.publish).toHaveBeenCalledWith(
        expect.objectContaining({ backend: expect.objectContaining({ strandedRepositoryCount: 2 }) }),
      );
      expect(warn).toHaveBeenCalledWith(
        "Could not move 2 backup(s) onto this server's connection",
        expect.objectContaining({ message: 'Bad Gateway' }),
      );
    });

    it('warns about the backups a partial adoption left behind', async () => {
      approveRelink();
      const warn = jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(adoptRepositories).mockResolvedValue({
        adopted: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f'],
        skipped: [{ id: '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f', reason: 'OTHER_CONNECTION_TYPE' }],
      } as never);
      const { service, config } = makeService(cloud, true, immichInstance, cloudRepositories);

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toMatchObject({
        status: 'SUCCESS',
        strandedRepositoryCount: 1,
      });
      expect(config.setStrandedRepositoryCount).toHaveBeenCalledWith(1);
      expect(warn).toHaveBeenCalledWith(
        "Could not move 1 backup(s) onto this server's connection: 8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f (OTHER_CONNECTION_TYPE)",
      );
    });

    it('logs backups missing on the service without counting them as on another connection', async () => {
      approveRelink();
      const warn = jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(adoptRepositories).mockResolvedValue({
        adopted: ['5f0c6a0e-6b1f-4c43-9d3a-1a2b3c4d5e6f'],
        skipped: [{ id: '8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f', reason: 'NOT_FOUND' }],
      } as never);
      const { service, config } = makeService(cloud, true, immichInstance, cloudRepositories);

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toMatchObject({
        status: 'SUCCESS',
        strandedRepositoryCount: undefined,
      });
      expect(config.setStrandedRepositoryCount).toHaveBeenCalledWith(0);
      expect(warn).toHaveBeenCalledWith(
        "Could not move 1 backup(s) onto this server's connection: 8e2d1c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f (NOT_FOUND)",
      );
    });
  });

  describe('token', () => {
    it('reports pending without connecting the backend', async () => {
      jest.mocked(oidcDeviceToken).mockResolvedValue({ status: 'PENDING' } as never);
      const { service, backend } = makeService();

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'PENDING',
      });
      expect(backend.updateBackend).not.toHaveBeenCalled();
    });

    it('tells the client to slow down without connecting the backend', async () => {
      jest.mocked(oidcDeviceToken).mockResolvedValue({ status: 'SLOW_DOWN' } as never);
      const { service, backend } = makeService();

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'SLOW_DOWN',
      });
      expect(backend.updateBackend).not.toHaveBeenCalled();
    });

    it('fails as unknown when the well-known cannot be read during a poll', async () => {
      jest.spyOn(yuccaWellKnown, 'getBaseUrl').mockRejectedValue(new Error('no well-known'));
      const { service } = makeService();

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'UNKNOWN',
      });
      expect(oidcDeviceToken).not.toHaveBeenCalled();
    });

    it('sends the connection of this instance', async () => {
      jest.mocked(oidcDeviceToken).mockResolvedValue({ status: 'PENDING' } as never);
      const { service } = makeService();

      await service.connectDeviceToken({ deviceCode: 'device-code' });

      expect(oidcDeviceToken).toHaveBeenCalledWith(
        { deviceCode: 'device-code', connectionType: 'immich', connectionName: 'photos.example' },
        requestOptions,
      );
    });

    it.each([
      { instance: { immichIntegration: false }, expected: 'standalone-7c9e6679' },
      { instance: { immichIntegration: true }, expected: 'immich-7c9e6679' },
      { instance: { immichIntegration: false, externalBaseUrl: 'not a url' }, expected: 'standalone-7c9e6679' },
    ])(
      'identifies an instance without an external URL by its installation as $expected',
      async ({ instance, expected }) => {
        jest.mocked(oidcDeviceToken).mockResolvedValue({ status: 'PENDING' } as never);
        const { service } = makeService(undefined, true, instance);

        await service.connectDeviceToken({ deviceCode: 'device-code' });

        expect(oidcDeviceToken).toHaveBeenCalledWith(
          expect.objectContaining({ connectionName: expected }),
          requestOptions,
        );
      },
    );

    it('stores the upstream token and returns only the local session token', async () => {
      jest
        .mocked(oidcDeviceToken)
        .mockResolvedValue({ status: 'SUCCESS', accessToken: 'yucca-token', userId: 'user' } as never);
      const { service, backend } = makeService();

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'SUCCESS',
        accessToken: 'local-session-token',
        backendId: expect.any(String),
      });
      expect(backend.updateBackend).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ accessToken: 'yucca-token', userId: 'user' }),
      );
    });

    it('returns no token when this instance does not require a session', async () => {
      jest
        .mocked(oidcDeviceToken)
        .mockResolvedValue({ status: 'SUCCESS', accessToken: 'yucca-token', userId: 'user' } as never);
      const { service } = makeService(undefined, false);

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'SUCCESS',
        accessToken: undefined,
        backendId: expect.any(String),
      });
    });

    it('reports any upstream failure as a failed device flow', async () => {
      jest.mocked(oidcDeviceToken).mockResolvedValue({ status: 'FAILURE', reason: 'ACCESS_DENIED' } as never);
      const { service, backend } = makeService();

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'DEVICE_FLOW_FAILED',
      });
      expect(backend.updateBackend).not.toHaveBeenCalled();
    });

    it('fails as not connected when signing in before the instance is connected', async () => {
      const { service } = makeService();

      await expect(service.sessionDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'NOT_CONNECTED',
      });
      expect(oidcDeviceIdentity).not.toHaveBeenCalled();
    });

    it('issues a session when the owner of the instance signs in', async () => {
      jest.mocked(oidcDeviceIdentity).mockResolvedValue({ status: 'SUCCESS', userId: 'owner' } as never);
      const { service } = makeService(cloud);

      await expect(service.sessionDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'SUCCESS',
        accessToken: 'local-session-token',
      });
      expect(oidcDeviceIdentity).toHaveBeenCalledWith({ deviceCode: 'device-code' }, requestOptions);
    });

    it('fails as wrong account when another user signs in', async () => {
      jest.mocked(oidcDeviceIdentity).mockResolvedValue({ status: 'SUCCESS', userId: 'someone-else' } as never);
      const { service } = makeService(cloud);

      await expect(service.sessionDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'WRONG_ACCOUNT',
      });
    });

    it('fails as unknown when an approved connection has no access token', async () => {
      jest.mocked(oidcDeviceToken).mockResolvedValue({ status: 'SUCCESS', userId: 'user' } as never);
      const { service, backend } = makeService();

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'UNKNOWN',
      });
      expect(backend.updateBackend).not.toHaveBeenCalled();
    });

    it('records the owner of an instance that has none before checking the sign in', async () => {
      jest.mocked(oidcDeviceIdentity).mockResolvedValue({ status: 'SUCCESS', userId: 'owner' } as never);
      jest.mocked(getAuth).mockResolvedValue({ id: 'owner' } as never);
      const { service, backend } = makeService({ ...cloud, userId: undefined } as never);

      await expect(service.sessionDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'SUCCESS',
        accessToken: 'local-session-token',
      });
      expect(backend.updateBackend).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ userId: 'owner' }),
      );
    });

    it('reports any upstream failure on a sign in as a failed device flow', async () => {
      jest.mocked(oidcDeviceIdentity).mockResolvedValue({ status: 'FAILURE', reason: 'EXPIRED' } as never);
      const { service } = makeService(cloud);

      await expect(service.sessionDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'DEVICE_FLOW_FAILED',
      });
    });

    it('fails as unknown when the FUTO Backups API cannot be reached', async () => {
      jest.mocked(oidcDeviceToken).mockRejectedValue(new Error('unreachable'));
      const { service } = makeService();

      await expect(service.connectDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'UNKNOWN',
      });
    });
  });
});
