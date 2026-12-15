import { jest } from '@jest/globals';
import { NotFoundException } from '@nestjs/common';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { getAuth, getBilling, listConnections } = await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { BackendService } = await import('./backend.service.js');
const { LoggingRepository } = await import('../repositories/logging.repository.js');
const { CloudSignedOutError } = await import('../utils/errors.js');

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
    jest.restoreAllMocks();
    jest.mocked(listConnections).mockReset();
    jest.mocked(getAuth).mockReset();
    jest.mocked(getBilling).mockReset();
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

  describe('getBilling', () => {
    it('answers with the billing of the connected FUTO Backups account', async () => {
      const billing = { status: 'active', statements: [] };
      jest.mocked(getBilling).mockResolvedValue(billing as never);

      await expect(makeService(new YuccaBackend(cloudConfiguration)).getBilling()).resolves.toEqual(billing);
    });

    it('answers with not found without a FUTO Backups account', async () => {
      await expect(makeService().getBilling()).rejects.toThrow(NotFoundException);
      expect(getBilling).not.toHaveBeenCalled();
    });

    it('answers with a typed signed-out error once FUTO Backups rejects the session', async () => {
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(getBilling).mockRejectedValue(Object.assign(new Error('Error: 401'), { status: 401 }));
      const service = makeService(new YuccaBackend({ ...cloudConfiguration, accessToken: 'revoked-billing' }));

      await expect(service.getBilling()).rejects.toThrow(CloudSignedOutError);
    });
  });
});
