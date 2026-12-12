import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../../src/modules/admin.module.js';
import { newMetricServiceMock } from '../mocks.js';
import { testUtils } from './testUtils.js';

const authCookie = ['yucca-admin-sub=admin', 'yucca-admin-access-token=token'];

describe('StatsController (e2e)', () => {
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

  describe('GET /stats', () => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).get('/api/stats').expect(401);
    });

    it('counts users and repositories by connection type', async () => {
      const recent = await testUtils.createUser();
      await testUtils.createUser({ createdAt: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000) });
      await testUtils.createUser({ disabled: true, createdAt: new Date('2020-01-01') });
      const immich = await testUtils.createConnection(recent.id);
      const restic = await testUtils.createConnection(recent.id, { type: 'restic', name: 'cli' });
      const photos = await testUtils.createRepository(recent.id, { name: 'photos', connectionId: immich.id });
      await testUtils.createRepository(recent.id, { name: 'docs', connectionId: immich.id });
      const cli = await testUtils.createRepository(recent.id, { name: 'cli', connectionId: restic.id });
      await testUtils.setRepositoryMetrics(photos.id, { sizeBytes: 300 });
      await testUtils.setRepositoryMetrics(cli.id, { sizeBytes: 20 });

      const { body } = await request(app.getHttpServer()).get('/api/stats').set('Cookie', authCookie).expect(200);

      expect(body).toEqual({
        users: { total: 3, disabled: 1, createdLastWeek: 1, createdLastMonth: 2 },
        repositories: {
          total: 3,
          sizeBytes: 320,
          byConnectionType: [
            { connectionType: 'immich', count: 2, sizeBytes: 300 },
            { connectionType: 'restic', count: 1, sizeBytes: 20 },
          ],
          siteCodes: ['local'],
        },
      });
    });
  });
});
