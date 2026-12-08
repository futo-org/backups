import { jest } from '@jest/globals';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { getAuth, listConnections } = await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { BackendService } = await import('./backend.service.js');
const { LoggingRepository } = await import('../repositories/logging.repository.js');
const { CloudSignedOutError } = await import('../utils/errors.js');

const cloudConfiguration = { type: BackendType.Yucca, url: 'https://backups.test', accessToken: 'token' } as const;

const makeService = (backend?: unknown, rows: unknown[] = [], strandedRepositoryCount = 0) =>
  new BackendService(
    {
      getBackend: jest.fn(() => Promise.resolve(backend && { id: 'cloud', backend })),
      getBackends: jest.fn(() => Promise.resolve(rows)),
    } as never,
    { publish: jest.fn() } as never,
    { submitStructuredLog: jest.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { getStrandedRepositoryCount: jest.fn(() => Promise.resolve(strandedRepositoryCount)) } as never,
  );

describe(BackendService.name, () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(listConnections).mockReset();
    jest.mocked(getAuth).mockReset();
  });

  describe('getBackends', () => {
    it('reports the email of the linked FUTO Backups account', async () => {
      jest.mocked(getAuth).mockResolvedValue({ email: 'user@example.com' } as never);

      const { backends } = await makeService(undefined, [
        { id: 'cloud', configuration: cloudConfiguration },
      ]).getBackends();

      expect(backends).toEqual([
        {
          id: 'cloud',
          type: BackendType.Yucca,
          description: 'https://backups.test',
          isOnline: true,
          signedOut: false,
          error: undefined,
          strandedRepositoryCount: undefined,
          email: 'user@example.com',
          webUrl: 'https://backups.test',
        },
      ]);
    });

    it('reports the FUTO Backups account offline without an email when its token is rejected', async () => {
      const error = new Error('Unauthorized');
      jest.mocked(getAuth).mockRejectedValue(error);

      const { backends } = await makeService(undefined, [
        { id: 'cloud', configuration: cloudConfiguration },
      ]).getBackends();

      expect(backends[0]).toMatchObject({
        isOnline: false,
        error,
        email: undefined,
        webUrl: 'https://backups.test',
      });
    });

    it('reports the backups the last login left on another connection', async () => {
      jest.mocked(getAuth).mockResolvedValue({ email: 'user@example.com' } as never);

      const { backends } = await makeService(
        undefined,
        [
          { id: 'cloud', configuration: cloudConfiguration },
          { id: 'local', configuration: { type: BackendType.Local, path: '/backups' } },
        ],
        2,
      ).getBackends();

      expect(backends).toEqual([
        expect.objectContaining({ id: 'cloud', strandedRepositoryCount: 2 }),
        expect.objectContaining({ id: 'local', strandedRepositoryCount: undefined }),
      ]);
    });

    it('flags the FUTO Backups account as signed out once its session is rejected', async () => {
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(getAuth).mockRejectedValue(Object.assign(new Error('Error: 401'), { status: 401 }));

      const { backends } = await makeService(undefined, [
        { id: 'cloud', configuration: { ...cloudConfiguration, accessToken: 'revoked-backends' } },
      ]).getBackends();

      expect(backends[0]).toMatchObject({ isOnline: false, signedOut: true });
    });
  });

  describe('getUsage', () => {
    it('sums the billed bytes of every connection on the account', async () => {
      jest.mocked(listConnections).mockResolvedValue({
        connections: [
          { id: 'immich', billableBytes: 4096, sizeBytes: 4096 },
          { id: 'standalone', billableBytes: 3 * 1024 * 1024, sizeBytes: 10 },
        ],
      } as never);

      await expect(makeService(new YuccaBackend(cloudConfiguration)).getUsage()).resolves.toEqual({
        billableBytes: 4096 + 3 * 1024 * 1024,
      });
    });

    it('answers with a typed signed-out error once FUTO Backups rejects the session', async () => {
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(listConnections).mockRejectedValue(Object.assign(new Error('Error: 401'), { status: 401 }));
      const service = makeService(new YuccaBackend({ ...cloudConfiguration, accessToken: 'revoked-usage' }));

      await expect(service.getUsage()).rejects.toThrow(CloudSignedOutError);
      await expect(service.getUsage()).rejects.toMatchObject({ status: 409 });
      expect(listConnections).toHaveBeenCalledTimes(1);
    });

    it('reports nothing billed without a FUTO Backups account', async () => {
      await expect(makeService().getUsage()).resolves.toEqual({ billableBytes: 0 });
      expect(listConnections).not.toHaveBeenCalled();
    });
  });
});
