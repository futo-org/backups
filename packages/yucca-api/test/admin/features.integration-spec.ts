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

describe('FeaturesController (e2e)', () => {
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

  describe('GET /features', () => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).get('/api/features').expect(401);
    });

    it('lists the registry with override counts', async () => {
      const user = await testUtils.createUser();
      await request(app.getHttpServer())
        .put(`/api/user/${user.id}/features/connection-restic`)
        .set('Cookie', authCookie)
        .send({ value: true, reason: 'testing' })
        .expect(200);

      const { body } = await request(app.getHttpServer()).get('/api/features').set('Cookie', authCookie).expect(200);

      const flag = body.flags.find((f: { key: string }) => f.key === 'connection-restic');
      expect(flag).toMatchObject({ key: 'connection-restic', default: false, stage: 'experimental', overrides: 1 });
    });
  });

  describe('PUT/DELETE /user/:id/features/:flag', () => {
    it('sets, resolves, and clears an override', async () => {
      const user = await testUtils.createUser();

      await request(app.getHttpServer())
        .put(`/api/user/${user.id}/features/connection-restic`)
        .set('Cookie', authCookie)
        .send({ value: true, reason: 'beta cohort 1' })
        .expect(200);

      let { body } = await request(app.getHttpServer())
        .get(`/api/user/${user.id}/features`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(body.features).toEqual({
        'connection-restic': true,
        'support-log-streaming': false,
        'immich-database-dump-alert': false,
        families: true,
        billing: true,
        'restic-import': false,
        'bit-units': false,
      });
      expect(body.overrides).toEqual([
        expect.objectContaining({ flag: 'connection-restic', value: true, setBy: 'admin', reason: 'beta cohort 1' }),
      ]);

      await request(app.getHttpServer())
        .delete(`/api/user/${user.id}/features/connection-restic`)
        .set('Cookie', authCookie)
        .expect(204);

      ({ body } = await request(app.getHttpServer())
        .get(`/api/user/${user.id}/features`)
        .set('Cookie', authCookie)
        .expect(200));
      expect(body.features).toEqual({
        'connection-restic': false,
        'support-log-streaming': false,
        'immich-database-dump-alert': false,
        families: true,
        billing: true,
        'restic-import': false,
        'bit-units': false,
      });
      expect(body.overrides).toEqual([]);
    });

    it('rejects unknown flags', async () => {
      const user = await testUtils.createUser();
      await request(app.getHttpServer())
        .put(`/api/user/${user.id}/features/not-a-flag`)
        .set('Cookie', authCookie)
        .send({ value: true })
        .expect(400);
    });

    it('clears an override whose flag left the registry', async () => {
      const user = await testUtils.createUser();
      await testUtils.setFeatureOverride(user.id, 'retired-flag', true);

      await request(app.getHttpServer())
        .delete(`/api/user/${user.id}/features/retired-flag`)
        .set('Cookie', authCookie)
        .expect(204);

      const { body } = await request(app.getHttpServer())
        .get(`/api/user/${user.id}/features`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(body.overrides).toEqual([]);
    });
  });

  describe('POST /features/:flag/enable-batch', () => {
    it('enables the oldest users without an override first', async () => {
      const first = await testUtils.createUser({ name: 'first', createdAt: new Date('2026-01-01T00:00:00Z') });
      const second = await testUtils.createUser({ name: 'second', createdAt: new Date('2026-02-01T00:00:00Z') });
      const third = await testUtils.createUser({ name: 'third', createdAt: new Date('2026-03-01T00:00:00Z') });

      const { body } = await request(app.getHttpServer())
        .post('/api/features/connection-restic/enable-batch')
        .set('Cookie', authCookie)
        .send({ count: 2 })
        .expect(201);

      expect(body.enabled).toHaveLength(2);
      expect(body.enabled.map((e: { userId: string }) => e.userId)).toEqual([first.id, second.id]);

      const { body: second_run } = await request(app.getHttpServer())
        .post('/api/features/connection-restic/enable-batch')
        .set('Cookie', authCookie)
        .send({ count: 2 })
        .expect(201);
      expect(second_run.enabled.map((e: { userId: string }) => e.userId)).toEqual([third.id]);
    });

    it('lists users with overrides for a flag', async () => {
      const user = await testUtils.createUser();
      await request(app.getHttpServer())
        .put(`/api/user/${user.id}/features/connection-restic`)
        .set('Cookie', authCookie)
        .send({ value: false, reason: 'opt-out' })
        .expect(200);

      const { body } = await request(app.getHttpServer())
        .get('/api/features/connection-restic/users')
        .set('Cookie', authCookie)
        .expect(200);

      expect(body.items).toEqual([
        expect.objectContaining({ userId: user.id, email: user.email, value: false, reason: 'opt-out' }),
      ]);
    });
  });
});
