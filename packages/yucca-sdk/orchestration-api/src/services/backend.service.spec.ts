import { jest } from '@jest/globals';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { getAuth, listConnections } = await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { BackendService } = await import('./backend.service.js');

const cloudConfiguration = { type: BackendType.Yucca, url: 'https://backups.test', accessToken: 'token' } as const;

const makeService = (backend?: unknown, rows: unknown[] = []) =>
  new BackendService(
    {
      getBackend: jest.fn(() => Promise.resolve(backend && { id: 'cloud', backend })),
      getBackends: jest.fn(() => Promise.resolve(rows)),
    } as never,
    { publish: jest.fn() } as never,
    { submitStructuredLog: jest.fn() } as never,
  );

describe(BackendService.name, () => {
  afterEach(() => {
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
          error: undefined,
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

    it('reports nothing billed without a FUTO Backups account', async () => {
      await expect(makeService().getUsage()).resolves.toEqual({ billableBytes: 0 });
      expect(listConnections).not.toHaveBeenCalled();
    });
  });
});
