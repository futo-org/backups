import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { createRepository, getAuth, getRepositories, getRepository, listConnections } =
  await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { REPOSITORY_DEFAULT_CLOUD_UUID } = await import('../const.js');
const { ResticEndpointService } = await import('./resticEndpoint.service.js');

const cloudConfiguration = {
  type: BackendType.Yucca,
  url: 'https://backups.test',
  accessToken: 'yucca-token',
} as const;
const createdAt = new Date('2026-12-01T00:00:00Z');

type Row = { id: string; name: string; secretHash: string; remoteId: string; appendOnly: boolean; createdAt: Date };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const endpointRow = (remoteId: string): Row => ({
  id: `endpoint-${remoteId}`,
  name: remoteId,
  secretHash: 'hash',
  remoteId,
  appendOnly: false,
  createdAt,
});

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

const makeService = ({ enabled = true, connected = true, leader = false } = {}) => {
  const rows: Row[] = [];
  const repository = {
    getAll: jest.fn(() => Promise.resolve([...rows])),
    get: jest.fn((id: string) => Promise.resolve(rows.find((row) => row.id === id))),
    getByName: jest.fn((name: string) => Promise.resolve(rows.find((row) => row.name === name))),
    getByRemoteId: jest.fn((remoteId: string) => Promise.resolve(rows.find((row) => row.remoteId === remoteId))),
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

  const backupRepositories = {
    getAll: jest.fn(() =>
      Promise.resolve([
        { remoteId: 'backups-remote', backendId: REPOSITORY_DEFAULT_CLOUD_UUID },
        { remoteId: 'local-disk', backendId: 'local' },
      ]),
    ),
  };

  const moduleConfig = {
    get: jest.fn(() => ({ resticEndpoints: enabled ? { listen: '0.0.0.0:22677' } : undefined })),
    hasLock: jest.fn(() => leader),
  };

  const proxy = makeProxy();
  const proxyPool = {
    isAvailable: jest.fn(() => Promise.resolve(true)),
    getEndpointsProxy: jest.fn(() => Promise.resolve(proxy)),
  };

  const logger = { setContext: jest.fn(), log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const events = { publish: jest.fn() };

  const service = new ResticEndpointService(
    logger as never,
    repository as never,
    backends as never,
    backupRepositories as never,
    moduleConfig as never,
    proxyPool as never,
    { submitStructuredLog: jest.fn() } as never,
    events as never,
  );

  return { service, rows, repository, proxy, proxyPool, events };
};

describe(ResticEndpointService.name, () => {
  beforeEach(() => {
    jest
      .mocked(createRepository)
      .mockImplementation(({ name, worm }: { name: string; worm: boolean }) =>
        Promise.resolve({ repository: { id: 'remote-1', name, worm, metrics: { sizeBytes: 0 } } } as never),
      );
    jest.mocked(getRepositories).mockResolvedValue({
      repositories: [{ id: 'remote-1', metrics: { sizeBytes: 4096 } }],
    } as never);
  });

  afterEach(() => {
    jest.mocked(createRepository).mockReset();
    jest.mocked(getRepositories).mockReset();
    jest.mocked(getRepository).mockReset();
    jest.mocked(listConnections).mockReset();
    jest.mocked(getAuth).mockReset();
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

  describe('createEndpoint with an existing repository', () => {
    beforeEach(() => {
      jest.mocked(getRepository).mockResolvedValue({
        repository: { id: 'old-laptop', name: 'old-laptop', worm: true, metrics: { sizeBytes: 8192 } },
      } as never);
    });

    it('serves the repository without creating one and inherits its append-only setting', async () => {
      const { service, proxy, rows } = makeService();

      const { endpoint } = await service.createEndpoint({
        name: 'restore',
        appendOnly: false,
        repositoryId: 'old-laptop',
      });

      expect(createRepository).not.toHaveBeenCalled();
      expect(endpoint).toEqual(
        expect.objectContaining({ name: 'restore', appendOnly: true, repositoryId: 'old-laptop', sizeBytes: 8192 }),
      );
      expect(proxy.endpoints).toHaveBeenLastCalledWith('yucca-token', [
        { name: 'restore', secretHash: rows[0].secretHash, repositoryId: 'old-laptop' },
      ]);
    });

    it('refuses a repository another endpoint already serves', async () => {
      const { service, rows } = makeService();
      await service.createEndpoint({ name: 'laptop', appendOnly: false, repositoryId: 'old-laptop' });

      await expect(
        service.createEndpoint({ name: 'restore', appendOnly: false, repositoryId: 'old-laptop' }),
      ).rejects.toThrow('already served by the endpoint "laptop"');
      expect(rows).toHaveLength(1);
    });

    it('refuses a repository holding the backups of this instance', async () => {
      const { service, rows } = makeService();

      await expect(
        service.createEndpoint({ name: 'restore', appendOnly: false, repositoryId: 'backups-remote' }),
      ).rejects.toThrow('backups of this instance');
      expect(getRepository).not.toHaveBeenCalled();
      expect(rows).toHaveLength(0);
    });

    it('reports a repository that is not in the account', async () => {
      const { service, rows } = makeService();
      jest.mocked(getRepository).mockRejectedValue(Object.assign(new Error('Not Found'), { status: 404 }));

      await expect(
        service.createEndpoint({ name: 'restore', appendOnly: false, repositoryId: 'missing' }),
      ).rejects.toThrow('Repository not found');
      expect(rows).toHaveLength(0);
    });
  });

  describe('getAttachableRepositories', () => {
    it('leaves out the backups of this instance and served repositories, and names connections', async () => {
      const { service } = makeService();
      jest.mocked(getRepository).mockResolvedValue({
        repository: { id: 'served', name: 'served', worm: false, metrics: { sizeBytes: 0 } },
      } as never);
      await service.createEndpoint({ name: 'served', appendOnly: false, repositoryId: 'served' });
      jest.mocked(getRepositories).mockResolvedValue({
        repositories: [
          {
            id: 'photos',
            name: 'photos',
            worm: false,
            connectionId: 'immich',
            connectionType: 'immich',
            metrics: { sizeBytes: 3 },
          },
          {
            id: 'served',
            name: 'served',
            worm: false,
            connectionId: 'own',
            connectionType: 'standalone',
            metrics: { sizeBytes: 0 },
          },
          {
            id: 'backups-remote',
            name: 'backups',
            worm: false,
            connectionId: 'own',
            connectionType: 'standalone',
            metrics: { sizeBytes: 1 },
          },
          {
            id: 'old-laptop',
            name: 'old-laptop',
            worm: true,
            connectionId: 'own',
            connectionType: 'standalone',
            metrics: { sizeBytes: 2 },
          },
        ],
      } as never);
      jest.mocked(listConnections).mockResolvedValue({
        connections: [
          { id: 'immich', name: 'Home Immich' },
          { id: 'own', name: 'nas' },
        ],
      } as never);
      jest.mocked(getAuth).mockResolvedValue({ connectionId: 'own' } as never);

      await expect(service.getAttachableRepositories()).resolves.toEqual({
        repositories: [
          {
            id: 'old-laptop',
            name: 'old-laptop',
            appendOnly: true,
            sizeBytes: 2,
            connectionName: 'nas',
            connectionType: 'standalone',
            thisInstance: true,
          },
          {
            id: 'photos',
            name: 'photos',
            appendOnly: false,
            sizeBytes: 3,
            connectionName: 'Home Immich',
            connectionType: 'immich',
            thisInstance: false,
          },
        ],
      });
    });

    it('refuses before the instance is connected to FUTO Backups', async () => {
      const { service } = makeService({ connected: false });

      await expect(service.getAttachableRepositories()).rejects.toThrow('Connect');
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

  describe('other instances', () => {
    it.each<[string, (service: ResticEndpointService, id: string) => Promise<unknown>]>([
      ['rotating a secret', (service, id) => service.rotateSecret(id)],
      ['removing an endpoint', (service, id) => service.removeEndpoint(id)],
    ])('are told to resync after %s', async (_, change) => {
      const { service, events } = makeService();
      const { endpoint } = await service.createEndpoint({ name: 'laptop', appendOnly: false });
      events.publish.mockClear();

      await change(service, endpoint.id);

      expect(events.publish).toHaveBeenCalledWith({ type: 'ResticEndpointsUpdate' });
    });

    it('are told to resync after an endpoint is created', async () => {
      const { service, events } = makeService();

      await service.createEndpoint({ name: 'laptop', appendOnly: false });

      expect(events.publish).toHaveBeenCalledWith({ type: 'ResticEndpointsUpdate' });
    });

    it('pushes the endpoint table when another instance changed it', async () => {
      const { service, proxy, rows } = makeService();
      await service.createEndpoint({ name: 'laptop', appendOnly: false });
      rows.push({ ...rows[0], name: 'desktop', secretHash: 'other' });

      await service.onEvent({ type: 'ResticEndpointsUpdate' });

      expect(proxy.endpoints).toHaveBeenLastCalledWith('yucca-token', [
        expect.objectContaining({ name: 'laptop' }),
        expect.objectContaining({ name: 'desktop', secretHash: 'other' }),
      ]);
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

  describe('reportSizes', () => {
    let measure: jest.SpiedFunction<InstanceType<typeof YuccaBackend>['getPackedDataSize']>;
    let submit: jest.SpiedFunction<InstanceType<typeof YuccaBackend>['submitMetricRepositorySize']>;

    beforeEach(() => {
      measure = jest
        .spyOn(YuccaBackend.prototype, 'getPackedDataSize')
        .mockImplementation((id) => Promise.resolve(id === 'remote-1' ? 1024 : 2048));
      submit = jest.spyOn(YuccaBackend.prototype, 'submitMetricRepositorySize').mockImplementation(() => {});
      jest.mocked(getRepositories).mockResolvedValue({
        repositories: [
          { id: 'remote-1', metrics: { sizeBytes: 0 } },
          { id: 'remote-2', metrics: { sizeBytes: 0, lastBackup: null } },
          { id: 'reported', metrics: { sizeBytes: 9999, lastBackup: '2026-12-02T00:00:00Z' } },
        ],
      } as never);
    });

    afterEach(() => {
      measure.mockRestore();
      submit.mockRestore();
    });

    it('submits the packed size of every endpoint repository no backup client reports on', async () => {
      const { service, rows } = makeService({ leader: true });
      rows.push(endpointRow('remote-1'), endpointRow('remote-2'), endpointRow('reported'));

      await service.reportSizes();

      expect(measure).toHaveBeenCalledTimes(2);
      expect(submit).toHaveBeenCalledWith('remote-1', 1024);
      expect(submit).toHaveBeenCalledWith('remote-2', 2048);
      expect(submit).not.toHaveBeenCalledWith('reported', expect.anything());
    });

    it('keeps reporting the other repositories when one cannot be measured', async () => {
      const { service, rows } = makeService({ leader: true });
      rows.push(endpointRow('remote-1'), endpointRow('remote-2'));
      measure.mockRejectedValueOnce(new Error('listing failed'));

      await service.reportSizes();

      expect(submit).toHaveBeenCalledTimes(1);
      expect(submit).toHaveBeenCalledWith('remote-2', 2048);
    });

    it('leaves the measuring to the leader', async () => {
      const { service, rows } = makeService({ leader: false });
      rows.push(endpointRow('remote-1'));

      await service.reportSizes();

      expect(measure).not.toHaveBeenCalled();
    });

    it('does nothing when endpoints are not enabled', async () => {
      const { service, rows } = makeService({ leader: true, enabled: false });
      rows.push(endpointRow('remote-1'));

      await service.reportSizes();

      expect(measure).not.toHaveBeenCalled();
    });
  });
});
