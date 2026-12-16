import { jest } from '@jest/globals';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { listAnnouncements } = await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { yuccaWellKnown } = await import('../wellKnown.js');
const { AnnouncementService } = await import('./announcement.service.js');

const announcement = {
  id: 'a1',
  title: 'Maintenance',
  body: 'Backups pause tonight.',
  severity: 'warning',
  dismissable: true,
  link: null,
  expiresAt: '2030-01-01T00:00:00.000Z',
};

const makeService = (backend?: unknown) =>
  new AnnouncementService(
    { getBackend: jest.fn(() => Promise.resolve(backend && { id: 'cloud', backend })) } as never,
    { setContext: jest.fn(), warn: jest.fn() } as never,
  );

describe(AnnouncementService.name, () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(listAnnouncements).mockReset();
  });

  it('asks FUTO Backups with the linked account session', async () => {
    jest.mocked(listAnnouncements).mockResolvedValue({ items: [announcement] } as never);
    const backend = new YuccaBackend({ type: BackendType.Yucca, url: 'https://backups.test', accessToken: 'token' });

    const { items } = await makeService(backend).list('immich');

    expect(items).toEqual([announcement]);
    expect(listAnnouncements).toHaveBeenCalledWith(
      'immich',
      expect.objectContaining({
        baseUrl: 'https://backups.test',
        headers: { cookie: 'yucca-access-token=token' },
      }),
    );
  });

  it('asks FUTO Backups anonymously when no account is linked', async () => {
    jest.spyOn(yuccaWellKnown, 'getBaseUrl').mockResolvedValue('https://futo.test');
    jest.mocked(listAnnouncements).mockResolvedValue({ items: [announcement] } as never);

    const { items } = await makeService().list('standalone');

    expect(items).toEqual([announcement]);
    expect(listAnnouncements).toHaveBeenCalledWith(
      'standalone',
      expect.objectContaining({ baseUrl: 'https://futo.test' }),
    );
    expect(jest.mocked(listAnnouncements).mock.calls[0][1]).not.toHaveProperty('headers');
  });

  it('returns nothing when FUTO Backups is unreachable', async () => {
    jest.spyOn(yuccaWellKnown, 'getBaseUrl').mockResolvedValue('https://futo.test');
    jest.mocked(listAnnouncements).mockRejectedValue(new Error('offline'));

    await expect(makeService().list('immich')).resolves.toEqual({ items: [] });
  });
});
