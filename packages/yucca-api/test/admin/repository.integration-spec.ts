import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { BackupStatus } from 'src/schema/enum.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../../src/modules/admin.module.js';
import { newMetricServiceMock } from '../mocks.js';
import { testUtils } from './testUtils.js';

const authCookie = ['yucca-admin-sub=admin', 'yucca-admin-access-token=token'];

const names = async (app: INestApplication<App>, query: string) => {
  const { body } = await request(app.getHttpServer())
    .get(`/api/repository?${query}`)
    .set('Cookie', authCookie)
    .expect(200);
  return body as { items: { name: string }[]; nextCursor: string | null };
};

describe('RepositoryController (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(AdminOidcRepository)
      .useValue({ onModuleInit: jest.fn(), fetchUserInfo: jest.fn().mockResolvedValue({ sub: 'admin' }) })
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('/api');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await testUtils.resetDatabase();
  });

  describe('GET /repository', () => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).get('/api/repository').expect(401);
    });

    it('lists repositories with owner and metrics', async () => {
      const owner = await testUtils.createUser({ name: 'owner' });
      const repository = await testUtils.createRepository(owner.id, { name: 'Repo A' });

      const { body } = await request(app.getHttpServer()).get('/api/repository').set('Cookie', authCookie).expect(200);

      expect(body.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: repository.id,
            name: 'Repo A',
            worm: false,
            user: expect.objectContaining({ id: owner.id, name: 'owner', email: owner.email }),
            metrics: expect.objectContaining({ sizeBytes: expect.anything() }),
          }),
        ]),
      );
      expect(body.nextCursor).toBeNull();
    });

    it('filters by userId', async () => {
      const owner = await testUtils.createUser();
      const other = await testUtils.createUser();
      const repository = await testUtils.createRepository(owner.id);
      await testUtils.createRepository(other.id);

      const { body } = await request(app.getHttpServer())
        .get(`/api/repository?userId=${owner.id}`)
        .set('Cookie', authCookie)
        .expect(200);

      expect(body.items).toHaveLength(1);
      expect(body.items[0].id).toBe(repository.id);
    });
  });

  describe('GET /repository sorting and filters', () => {
    beforeEach(async () => {
      const alice = await testUtils.createUser({ email: 'alice@example.test' });
      const bob = await testUtils.createUser({ email: 'bob@example.test' });
      const restic = await testUtils.createConnection(bob.id, { type: 'restic', name: 'cli' });

      const big = await testUtils.createRepository(alice.id, { name: 'big' });
      const small = await testUtils.createRepository(alice.id, { name: 'small', worm: true });
      await testUtils.createRepository(bob.id, { name: 'empty', connectionId: restic.id });

      await testUtils.setRepositoryMetrics(big.id, {
        sizeBytes: 5000,
        lastBackup: new Date('2026-11-01'),
        lastBackupStatus: BackupStatus.Complete,
      });
      await testUtils.setRepositoryMetrics(small.id, {
        sizeBytes: 10,
        lastBackup: new Date('2026-11-20'),
        lastBackupStatus: BackupStatus.Failed,
      });
    });

    it('defaults to name order', async () => {
      const { items } = await names(app, '');
      expect(items.map((repository) => repository.name)).toEqual(['big', 'empty', 'small']);
    });

    it('sorts by size descending across cursor pages, repositories without metrics last', async () => {
      const first = await names(app, 'sort=size&order=desc&limit=2');
      const second = await names(app, `sort=size&order=desc&limit=2&cursor=${first.nextCursor}`);
      expect([...first.items, ...second.items].map((repository) => repository.name)).toEqual(['big', 'small', 'empty']);
    });

    it('sorts by last backup, never backed up first when ascending', async () => {
      const { items } = await names(app, 'sort=lastBackup&order=asc');
      expect(items.map((repository) => repository.name)).toEqual(['empty', 'big', 'small']);
    });

    it.each([
      ['q=ALICE', ['big', 'small']],
      ['q=emp', ['empty']],
      ['connectionType=restic', ['empty']],
      ['worm=true', ['small']],
      ['status=failed', ['small']],
      ['status=none', ['empty']],
      ['siteCode=elsewhere', []],
    ])('filters with %s', async (query, expected) => {
      const { items } = await names(app, query);
      expect(items.map((repository) => repository.name)).toEqual(expected);
    });

    it('rejects an unknown sort field', async () => {
      await request(app.getHttpServer()).get('/api/repository?sort=owner').set('Cookie', authCookie).expect(400);
    });
  });

  describe('GET /repository/:id', () => {
    it('returns a repository with its owner and metrics', async () => {
      const owner = await testUtils.createUser({ name: 'owner' });
      const repository = await testUtils.createRepository(owner.id, { name: 'Repo B' });

      const { body } = await request(app.getHttpServer())
        .get(`/api/repository/${repository.id}`)
        .set('Cookie', authCookie)
        .expect(200);

      expect(body.repository).toEqual(
        expect.objectContaining({
          id: repository.id,
          name: 'Repo B',
          worm: false,
          user: expect.objectContaining({ id: owner.id }),
          metrics: expect.any(Object),
        }),
      );
    });
  });

  describe('PATCH /repository/:id', () => {
    it('updates the repository name', async () => {
      const owner = await testUtils.createUser();
      const repository = await testUtils.createRepository(owner.id, { name: 'Before' });

      const { body } = await request(app.getHttpServer())
        .patch(`/api/repository/${repository.id}`)
        .set('Cookie', authCookie)
        .send({ name: 'After' })
        .expect(200);

      expect(body.repository).toEqual(expect.objectContaining({ id: repository.id, name: 'After' }));
    });

    it('lets an admin disable WORM', async () => {
      const owner = await testUtils.createUser();
      const repository = await testUtils.createRepository(owner.id, { worm: true });

      const { body } = await request(app.getHttpServer())
        .patch(`/api/repository/${repository.id}`)
        .set('Cookie', authCookie)
        .send({ worm: false })
        .expect(200);

      expect(body.repository.worm).toBe(false);
    });
  });

  describe('DELETE /repository/:id', () => {
    it.todo('deletes a repository');
  });
});
