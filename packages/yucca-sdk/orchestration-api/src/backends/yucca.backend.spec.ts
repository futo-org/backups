import { jest } from '@jest/globals';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { createResticUrl } = await import('@futo-org/backups-api-client');
const { BackendType } = await import('../enum.js');
const { ResticProxy } = await import('../proxy/resticProxy.js');
const { ResticProxyPool } = await import('../proxy/resticProxyPool.js');
const { LoggingRepository } = await import('../repositories/logging.repository.js');
const { YuccaBackend } = await import('./yucca.backend.js');

function newBackend() {
  return new YuccaBackend({ type: BackendType.Yucca, url: 'https://yucca.test', accessToken: 'access-token' });
}

describe(YuccaBackend.name, () => {
  const proxy = { createUrl: jest.fn(ResticProxy.prototype.createUrl), address: '127.0.0.1:4000' };

  beforeEach(() => {
    jest.mocked(createResticUrl).mockResolvedValue({ url: 'rest:https://direct.test/repository-id' });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(createResticUrl).mockReset();
    proxy.createUrl.mockClear();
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

  describe('getPackedDataSize', () => {
    it('sums the pack sizes of the restic v2 listing, authenticating with the URL credentials', async () => {
      const backend = newBackend();
      jest.spyOn(backend, 'getResticEndpoint').mockResolvedValue('rest:https://restic:a%2Bb@direct.test/repository-id');
      const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json([
          { name: 'aa', size: 1000 },
          { name: 'bb', size: 24 },
        ]),
      );

      await expect(backend.getPackedDataSize('repository-id')).resolves.toBe(1024);

      const [url, init] = fetch.mock.calls[0];
      expect(String(url)).toBe('https://direct.test/repository-id/data/');
      expect(init?.headers).toEqual({
        accept: 'application/vnd.x.restic.rest.v2',
        authorization: `Basic ${Buffer.from('restic:a+b').toString('base64')}`,
      });
    });

    it('lists the root of a proxy URL', async () => {
      const backend = newBackend();
      jest
        .spyOn(backend, 'getResticEndpoint')
        .mockResolvedValue('rest:http://repository-id:access-token@127.0.0.1:4000');
      const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]));

      await expect(backend.getPackedDataSize('repository-id')).resolves.toBe(0);

      expect(String(fetch.mock.calls[0][0])).toBe('http://127.0.0.1:4000/data/');
    });

    it('throws on an unsuccessful listing', async () => {
      const backend = newBackend();
      jest.spyOn(backend, 'getResticEndpoint').mockResolvedValue('rest:https://restic:token@direct.test/repository-id');
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));

      await expect(backend.getPackedDataSize('repository-id')).rejects.toThrow('HTTP 403');
    });
  });
});
