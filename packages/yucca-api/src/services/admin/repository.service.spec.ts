import { generateHybridJwks } from '@common/server/jwt';
import { jest } from '@jest/globals';
import { adminEnv } from 'src/env.admin.js';
import { ResticJwtRepository } from 'src/repositories/resticJwt.repository.js';
import { RepositoryService } from './repository.service.js';

const newResticJwt = () =>
  new ResticJwtRepository({
    hybridPrivateKey: generateHybridJwks().privateJwk,
    expiresIn: adminEnv.RESTIC_JWT_EXPIRES_IN,
  });

const repositoryRow = {
  id: '00000000-0000-0000-0000-00000000000r',
  name: 'bench',
  worm: false,
  siteCode: 'local',
  storageClusterCode: 'local-dev',
  connectionId: '00000000-0000-0000-0000-00000000000c',
  connectionType: 'restic',
  user: { id: '00000000-0000-0000-0000-00000000000u', name: 'u', email: 'u@x', disabled: false },
  metrics: { sizeBytes: 0, lastStarted: null, lastBackup: null, lastSuccessfulBackup: null, lastBackupDuration: null },
};

const site = {
  code: 'local',
  display_name: 'Local development',
  description: '',
  rest_url: 'https://gw.example.net',
  default_cluster: 'local-dev',
  clusters: [{ code: 'local-dev', display_name: 'Local development storage', active: true }],
};

describe(RepositoryService.name, () => {
  let repositories: { [k: string]: jest.Mock };
  let users: { [k: string]: jest.Mock };
  let topology: { [k: string]: jest.Mock };
  let connections: { [k: string]: jest.Mock };
  let resticJwt: ResticJwtRepository;
  let sut: RepositoryService;

  beforeEach(() => {
    repositories = {
      list: jest.fn(),
      getWithOwner: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    };
    users = { getBySub: jest.fn(), create: jest.fn() };
    topology = {
      getSite: jest.fn().mockReturnValue(site),
      getActiveCluster: jest.fn().mockReturnValue(site.clusters[0]),
      hasSite: jest.fn(),
      hasCluster: jest.fn(),
    };
    connections = { getByUser: jest.fn(), getOrCreateByType: jest.fn().mockResolvedValue({ id: 'connection-id' }) };
    resticJwt = newResticJwt();
    sut = new RepositoryService(
      repositories as never,
      users as never,
      connections as never,
      resticJwt,
      topology as never,
    );
  });

  describe('create', () => {
    it('should use the given owner without touching users', async () => {
      repositories.create.mockResolvedValue(repositoryRow);
      repositories.getWithOwner.mockResolvedValue(repositoryRow);

      await expect(sut.create({ name: 'bench', userId: repositoryRow.user.id })).resolves.toEqual({
        repository: repositoryRow,
      });
      expect(connections.getOrCreateByType).toHaveBeenCalledWith(repositoryRow.user.id, 'restic', 'Manual restic');
      expect(repositories.create).toHaveBeenCalledWith({
        name: 'bench',
        userId: repositoryRow.user.id,
        connectionId: 'connection-id',
        worm: false,
        siteCode: 'local',
        storageClusterCode: 'local-dev',
      });
      expect(users.getBySub).not.toHaveBeenCalled();
    });

    it('should fall back to the existing service user', async () => {
      users.getBySub.mockResolvedValue({ id: 'service-user-id' });
      repositories.create.mockResolvedValue(repositoryRow);
      repositories.getWithOwner.mockResolvedValue(repositoryRow);

      await sut.create({ name: 'bench' });

      expect(users.getBySub).toHaveBeenCalledWith('yucca-admin-service');
      expect(users.create).not.toHaveBeenCalled();
      expect(connections.getOrCreateByType).toHaveBeenCalledWith('service-user-id', 'restic', 'admin');
      expect(repositories.create).toHaveBeenCalledWith(expect.objectContaining({ userId: 'service-user-id' }));
    });

    it('should create the service user on first use', async () => {
      users.getBySub.mockResolvedValue(null);
      users.create.mockResolvedValue({ id: 'new-service-user' });
      repositories.create.mockResolvedValue(repositoryRow);
      repositories.getWithOwner.mockResolvedValue(repositoryRow);

      await sut.create({ name: 'bench', worm: true });

      expect(users.create).toHaveBeenCalledWith(expect.objectContaining({ sub: 'yucca-admin-service' }));
      expect(repositories.create).toHaveBeenCalledWith({
        name: 'bench',
        userId: 'new-service-user',
        connectionId: 'connection-id',
        worm: true,
        siteCode: 'local',
        storageClusterCode: 'local-dev',
      });
    });
  });

  describe('url', () => {
    it('should 501 when restic signing is not configured', async () => {
      sut = new RepositoryService(
        repositories as never,
        users as never,
        connections as never,
        new ResticJwtRepository({ expiresIn: adminEnv.RESTIC_JWT_EXPIRES_IN }),
        topology as never,
      );

      await expect(sut.url(repositoryRow.id)).rejects.toThrowErrorMatchingInlineSnapshot(
        `"RESTIC_JWT_HYBRID_PRIVATE_KEY or RESTIC_JWT_PRIVATE_KEY is not configured"`,
      );
    });

    it('should mint a rest: URL from the site rest_url with verifiable hybrid claims', async () => {
      repositories.getWithOwner.mockResolvedValue(repositoryRow);

      const { url } = await sut.url(repositoryRow.id);
      expect(url.startsWith('rest:https://restic:')).toBe(true);

      const parsed = new URL(url.slice('rest:'.length));
      expect(parsed.host).toBe('gw.example.net');
      expect(parsed.pathname).toBe(`/${repositoryRow.id}`);
      expect(topology.getSite).toHaveBeenCalledWith('local');

      const token = decodeURIComponent(parsed.password);
      expect(JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString())).toMatchObject({
        alg: 'ML-DSA-65-ES384',
      });
      expect(resticJwt.verify(token)).toMatchObject({
        user: repositoryRow.user.id,
        repository: repositoryRow.id,
        writeOnce: false,
        storageCluster: 'local-dev',
        connection: repositoryRow.connectionType,
      });
    });

    it('should use the stamped cluster code when present', async () => {
      repositories.getWithOwner.mockResolvedValue({ ...repositoryRow, storageClusterCode: 'local-spice' });

      const { url } = await sut.url(repositoryRow.id);

      const parsed = new URL(url.slice('rest:'.length));
      expect(resticJwt.verify(decodeURIComponent(parsed.password))).toMatchObject({ storageCluster: 'local-spice' });
      expect(topology.getSite).toHaveBeenCalledWith('local');
    });
  });
});
