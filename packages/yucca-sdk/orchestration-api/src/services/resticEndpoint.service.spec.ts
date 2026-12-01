import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { createRepository, getRepositories } = await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { ResticEndpointService } = await import('./resticEndpoint.service.js');

const cloudConfiguration = {
  type: BackendType.Yucca,
  url: 'https://backups.test',
  accessToken: 'yucca-token',
} as const;
const createdAt = new Date('2026-12-01T00:00:00Z');

type Row = { id: string; name: string; secretHash: string; remoteId: string; appendOnly: boolean; createdAt: Date };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const makeProxy = () => {
  const process = new EventEmitter();
  return {
    endpointsPort: 22_677,
    process,
    endpoints: jest.fn(),
    stop: jest.fn(() => {
      process.emit('exit');
      return Promise.resolve();
    }),
  };
};

const makeService = ({ enabled = true, connected = true } = {}) => {
  const rows: Row[] = [];
  const repository = {
    getAll: jest.fn(() => Promise.resolve([...rows])),
    get: jest.fn((id: string) => Promise.resolve(rows.find((row) => row.id === id))),
    getByName: jest.fn((name: string) => Promise.resolve(rows.find((row) => row.name === name))),
    create: jest.fn((values: Omit<Row, 'id' | 'createdAt'>) => {
      const row = { ...values, id: `endpoint-${rows.length + 1}`, createdAt };
      rows.push(row);
      return Promise.resolve(row);
    }),
    updateSecretHash: jest.fn((id: string, secretHash: string) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (row) {
        row.secretHash = secretHash;
      }
      return Promise.resolve(row && { ...row });
    }),
    remove: jest.fn((id: string) => {
      rows.splice(
        rows.findIndex((row) => row.id === id),
        1,
      );
      return Promise.resolve();
    }),
  };

  const backends = {
    getBackend: jest.fn(() =>
      Promise.resolve(
        connected
          ? { id: 'cloud', configuration: cloudConfiguration, backend: new YuccaBackend(cloudConfiguration) }
          : undefined,
      ),
    ),
  };

  const moduleConfig = {
    get: jest.fn(() => ({ resticEndpoints: enabled ? { listen: '0.0.0.0:22677' } : undefined })),
  };

  const proxy = makeProxy();
  const proxyPool = {
    isAvailable: jest.fn(() => Promise.resolve(true)),
    getEndpointsProxy: jest.fn(() => Promise.resolve(proxy)),
  };

  const logger = { setContext: jest.fn(), log: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const service = new ResticEndpointService(
    logger as never,
    repository as never,
    backends as never,
    moduleConfig as never,
    proxyPool as never,
    { submitStructuredLog: jest.fn() } as never,
  );

  return { service, rows, repository, proxy, proxyPool };
};

describe(ResticEndpointService.name, () => {
  beforeEach(() => {
    jest.mocked(createRepository).mockResolvedValue({
      repository: { id: 'remote-1', name: 'laptop', worm: false, metrics: { sizeBytes: 0 } },
    } as never);
    jest.mocked(getRepositories).mockResolvedValue({
      repositories: [{ id: 'remote-1', metrics: { sizeBytes: 4096 } }],
    } as never);
  });

  afterEach(() => {
    jest.mocked(createRepository).mockReset();
    jest.mocked(getRepositories).mockReset();
  });

  describe('createEndpoint', () => {
    it('creates the repository up front and stores only a hash of the secret', async () => {
      const { service, rows } = makeService();

      const { endpoint, secret } = await service.createEndpoint({ name: 'laptop', appendOnly: true });

      expect(createRepository).toHaveBeenCalledWith({ name: 'laptop', worm: true }, expect.anything());
      expect(endpoint).toEqual(expect.objectContaining({ name: 'laptop', appendOnly: true, repositoryId: 'remote-1' }));
      expect(secret.length).toBeGreaterThanOrEqual(43);
      expect(rows[0].secretHash).toBe(sha256(secret));
      expect(JSON.stringify(rows)).not.toContain(secret);
    });

    it('pushes the endpoint table to the proxy with the cloud session', async () => {
      const { service, proxy, proxyPool, rows } = makeService();

      await service.createEndpoint({ name: 'laptop', appendOnly: false });

      expect(proxyPool.getEndpointsProxy).toHaveBeenCalledWith('https://backups.test/api', '0.0.0.0:22677');
      expect(proxy.endpoints).toHaveBeenLastCalledWith('yucca-token', [
        { name: 'laptop', secretHash: rows[0].secretHash, repositoryId: 'remote-1' },
      ]);
    });

    it('refuses a duplicate name without creating a repository', async () => {
      const { service } = makeService();
      await service.createEndpoint({ name: 'laptop', appendOnly: false });
      jest.mocked(createRepository).mockClear();

      await expect(service.createEndpoint({ name: 'laptop', appendOnly: false })).rejects.toThrow('already exists');
      expect(createRepository).not.toHaveBeenCalled();
    });

    it('creates one repository when the same name is submitted concurrently', async () => {
      const { service } = makeService();

      const results = await Promise.allSettled([
        service.createEndpoint({ name: 'laptop', appendOnly: false }),
        service.createEndpoint({ name: 'laptop', appendOnly: false }),
      ]);

      expect(createRepository).toHaveBeenCalledTimes(1);
      expect(results.map(({ status }) => status).toSorted()).toEqual(['fulfilled', 'rejected']);
    });

    it('refuses when endpoints are not enabled', async () => {
      const { service } = makeService({ enabled: false });

      await expect(service.createEndpoint({ name: 'laptop', appendOnly: false })).rejects.toThrow('not enabled');
      expect(createRepository).not.toHaveBeenCalled();
    });

    it('refuses before the instance is connected to FUTO Backups', async () => {
      const { service } = makeService({ connected: false });

      await expect(service.createEndpoint({ name: 'laptop', appendOnly: false })).rejects.toThrow('Connect');
      expect(createRepository).not.toHaveBeenCalled();
    });

    it('stores nothing when FUTO Backups cannot create the repository', async () => {
      const { service, rows } = makeService();
      jest.mocked(createRepository).mockRejectedValue(new Error('quota'));

      await expect(service.createEndpoint({ name: 'laptop', appendOnly: false })).rejects.toThrow(
        'could not create a repository',
      );
      expect(rows).toHaveLength(0);
    });
  });

  describe('rotateSecret', () => {
    it('replaces the secret and pushes the new hash', async () => {
      const { service, proxy, rows } = makeService();
      const created = await service.createEndpoint({ name: 'laptop', appendOnly: false });

      const rotated = await service.rotateSecret(created.endpoint.id);

      expect(rotated.secret).not.toBe(created.secret);
      expect(rows[0].secretHash).toBe(sha256(rotated.secret));
      expect(proxy.endpoints).toHaveBeenLastCalledWith('yucca-token', [
        expect.objectContaining({ secretHash: sha256(rotated.secret) }),
      ]);
    });
  });

  describe('revocation', () => {
    it('stops the listener and reports failure when a rotated secret cannot be pushed', async () => {
      const { service, proxy, repository } = makeService();
      const { endpoint } = await service.createEndpoint({ name: 'laptop', appendOnly: false });
      repository.getAll.mockRejectedValueOnce(new Error('database unavailable'));

      await expect(service.rotateSecret(endpoint.id)).rejects.toThrow('offline');

      expect(proxy.stop).toHaveBeenCalled();
      await expect(service.getEndpoints()).resolves.toEqual(expect.objectContaining({ port: undefined }));
    });

    it('stops the listener and reports failure when a deletion cannot be pushed', async () => {
      const { service, proxy, repository } = makeService();
      const { endpoint } = await service.createEndpoint({ name: 'laptop', appendOnly: false });
      repository.getAll.mockRejectedValueOnce(new Error('database unavailable'));

      await expect(service.removeEndpoint(endpoint.id)).rejects.toThrow('offline');

      expect(proxy.stop).toHaveBeenCalled();
    });
  });

  describe('removeEndpoint', () => {
    it('revokes the endpoint at the proxy', async () => {
      const { service, proxy } = makeService();
      const { endpoint } = await service.createEndpoint({ name: 'laptop', appendOnly: false });

      await service.removeEndpoint(endpoint.id);

      expect(proxy.endpoints).toHaveBeenLastCalledWith('yucca-token', []);
    });
  });

  describe('getEndpoints', () => {
    it('reports the listener port and repository sizes', async () => {
      const { service } = makeService();
      await service.createEndpoint({ name: 'laptop', appendOnly: false });

      const listed = await service.getEndpoints();

      expect(listed).toEqual(
        expect.objectContaining({
          enabled: true,
          port: 22_677,
          endpoints: [expect.objectContaining({ name: 'laptop', sizeBytes: 4096, createdAt: createdAt.toISOString() })],
        }),
      );
    });
  });

  describe('sync', () => {
    it('does not start a proxy before the instance is connected', async () => {
      const { service, proxyPool } = makeService({ connected: false });

      await service.bootstrap();

      expect(proxyPool.getEndpointsProxy).not.toHaveBeenCalled();
    });

    it('does not start a proxy when endpoints are not enabled', async () => {
      const { service, proxyPool } = makeService({ enabled: false });

      await service.bootstrap();

      expect(proxyPool.getEndpointsProxy).not.toHaveBeenCalled();
    });

    it('restarts the proxy after it exits', async () => {
      jest.useFakeTimers();
      try {
        const { service, proxy, proxyPool } = makeService();
        await service.bootstrap();

        proxy.process.emit('exit');
        await jest.runOnlyPendingTimersAsync();

        expect(proxyPool.getEndpointsProxy).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('retries a failed startup without waiting for a change', async () => {
      jest.useFakeTimers();
      try {
        const { service, proxy, proxyPool } = makeService();
        proxyPool.getEndpointsProxy.mockRejectedValueOnce(new Error('well-known unreachable'));

        await service.bootstrap();
        expect(proxy.endpoints).not.toHaveBeenCalled();

        await jest.runOnlyPendingTimersAsync();

        expect(proxyPool.getEndpointsProxy).toHaveBeenCalledTimes(2);
        expect(proxy.endpoints).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('cancels a pending retry on shutdown', async () => {
      jest.useFakeTimers();
      try {
        const { service, proxyPool } = makeService();
        proxyPool.getEndpointsProxy.mockRejectedValueOnce(new Error('well-known unreachable'));
        await service.bootstrap();

        service.beforeApplicationShutdown();
        await jest.runOnlyPendingTimersAsync();

        expect(proxyPool.getEndpointsProxy).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not restart the proxy while shutting down', async () => {
      jest.useFakeTimers();
      try {
        const { service, proxy, proxyPool } = makeService();
        await service.bootstrap();

        service.beforeApplicationShutdown();
        proxy.process.emit('exit');
        await jest.runOnlyPendingTimersAsync();

        expect(proxyPool.getEndpointsProxy).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
