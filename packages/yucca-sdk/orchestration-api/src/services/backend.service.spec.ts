import { jest } from '@jest/globals';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { getAuth, getBilling, listConnections } = await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { BackendService, explainS3Error } = await import('./backend.service.js');
const { S3RequestError } = await import('../backends/s3.client.js');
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

  describe('getFeatures', () => {
    it('returns the feature flags of the FUTO Backups account', async () => {
      jest.mocked(getAuth).mockResolvedValue({ features: { 'bit-units': true } } as never);

      await expect(makeService(new YuccaBackend(cloudConfiguration)).getFeatures()).resolves.toEqual({
        features: { 'bit-units': true },
      });
    });

    it('reports no flags without a FUTO Backups account', async () => {
      await expect(makeService().getFeatures()).resolves.toEqual({ features: {} });
      expect(getAuth).not.toHaveBeenCalled();
    });
  });

  describe('getBilling', () => {
    it('returns when the FUTO Backups account starts being charged and its estimate', async () => {
      jest.mocked(getBilling).mockResolvedValue({
        enabled: true,
        startsAt: '2027-01-01T00:00:00.000Z',
        started: false,
        estimate: { megabyteMonths: 10, carriedOverMegabyteMonths: 0, amount: 320, currency: 'eur' },
      } as never);

      await expect(makeService(new YuccaBackend(cloudConfiguration)).getBilling()).resolves.toEqual({
        billing: {
          startsAt: '2027-01-01T00:00:00.000Z',
          started: false,
          estimate: { amount: 320, currency: 'eur' },
        },
      });
    });

    it('reports nothing charged when the deployment takes no payments', async () => {
      jest.mocked(getBilling).mockResolvedValue({
        enabled: false,
        startsAt: '2026-01-01T00:00:00.000Z',
        started: true,
        estimate: null,
      } as never);

      await expect(makeService(new YuccaBackend(cloudConfiguration)).getBilling()).resolves.toEqual({
        billing: { startsAt: null, started: false, estimate: null },
      });
    });

    it('reports no billing without a FUTO Backups account', async () => {
      await expect(makeService().getBilling()).resolves.toEqual({ billing: null });
      expect(getBilling).not.toHaveBeenCalled();
    });
  });
});

describe('explainS3Error', () => {
  it.each([
    [new S3RequestError(404, 'NoSuchBucket', 'raw'), 'That bucket does not exist. Check the bucket name.'],
    [
      new S3RequestError(400, 'AuthorizationHeaderMalformed', 'raw'),
      'The bucket is in a different region. Check the region.',
    ],
    [
      new S3RequestError(403, 'SignatureDoesNotMatch', 'raw'),
      'Those keys were not accepted. Check the access key ID and secret access key.',
    ],
    [new S3RequestError(500, 'InternalError', 'raw'), 'The storage returned an error (HTTP 500).'],
    [new TypeError('fetch failed'), 'Could not reach that endpoint. Check the address.'],
  ])('explains %p', (error, message) => {
    expect(explainS3Error(error)).toBe(message);
  });
});
