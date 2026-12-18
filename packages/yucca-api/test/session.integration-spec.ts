import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

describe('SessionController (e2e)', () => {
  let app: INestApplication<App>;
  let user: { id: string };
  let session: { id: string; accessToken: string };
  let connection: { id: string };

  const cookie = (accessToken = session.accessToken) => `yucca-access-token=${accessToken}`;

  const createWebSession = (userId: string) => testUtils.createWebSession(userId, new CryptoRepository().randomHex(16));

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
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
    ({ user, session, connection } = await testUtils.createUser());
  });

  describe('GET /sessions', () => {
    it('401s without a session', async () => {
      await request(app.getHttpServer()).get('/api/sessions').expect(401);
    });

    it('lists web and device sessions with the activity of the caller', async () => {
      const device = await testUtils.createSession(user.id, connection.id);

      const { body } = await request(app.getHttpServer())
        .get('/api/sessions')
        .set('Cookie', cookie())
        .set('User-Agent', 'Mozilla/5.0 Firefox/133.0')
        .expect(200);

      expect(body.sessions).toHaveLength(2);
      expect(body.sessions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: session.id,
            current: true,
            userAgent: 'Mozilla/5.0 Firefox/133.0',
            lastSeenAt: expect.any(String),
            lastSeenIp: expect.any(String),
          }),
          expect.objectContaining({
            id: device.id,
            kind: 'device',
            current: false,
            connection: { id: connection.id, name: 'Immich', type: 'immich' },
          }),
        ]),
      );
    });

    it("does not list another user's sessions", async () => {
      const other = await testUtils.createUser('bar', 'bar@example.com', 'bar');

      const { body } = await request(app.getHttpServer()).get('/api/sessions').set('Cookie', cookie()).expect(200);

      expect(body.sessions.map(({ id }: { id: string }) => id)).not.toContain(other.session.id);
    });
  });

  describe('DELETE /sessions/:id', () => {
    it('signs out a device', async () => {
      const device = await testUtils.createSession(user.id, connection.id);

      await request(app.getHttpServer()).delete(`/api/sessions/${device.id}`).set('Cookie', cookie()).expect(204);

      await request(app.getHttpServer()).get('/api/auth').set('Cookie', cookie(device.accessToken)).expect(401);
      await request(app.getHttpServer()).get('/api/auth').set('Cookie', cookie()).expect(200);
    });

    it('refuses the current session', async () => {
      await request(app.getHttpServer()).delete(`/api/sessions/${session.id}`).set('Cookie', cookie()).expect(400);
    });

    it("404s another user's session", async () => {
      const other = await testUtils.createUser('bar', 'bar@example.com', 'bar');

      await request(app.getHttpServer())
        .delete(`/api/sessions/${other.session.id}`)
        .set('Cookie', cookie())
        .expect(404);

      await request(app.getHttpServer()).get('/api/auth').set('Cookie', cookie(other.session.accessToken)).expect(200);
    });

    it('404s an unknown session', async () => {
      await request(app.getHttpServer()).delete(`/api/sessions/${randomUUID()}`).set('Cookie', cookie()).expect(404);
    });
  });

  describe('DELETE /sessions/others', () => {
    it('signs out other web sessions and keeps devices and the caller', async () => {
      const current = await createWebSession(user.id);
      const otherBrowser = await createWebSession(user.id);
      const device = await testUtils.createSession(user.id, connection.id);
      const other = await testUtils.createUser('bar', 'bar@example.com', 'bar');
      const otherUsersBrowser = await createWebSession(other.user.id);

      const { body } = await request(app.getHttpServer())
        .delete('/api/sessions/others')
        .set('Cookie', cookie(current.accessToken))
        .expect(200);

      expect(body).toEqual({ revoked: 1 });
      await request(app.getHttpServer()).get('/api/auth').set('Cookie', cookie(otherBrowser.accessToken)).expect(401);
      await request(app.getHttpServer()).get('/api/auth').set('Cookie', cookie(current.accessToken)).expect(200);
      await request(app.getHttpServer()).get('/api/auth').set('Cookie', cookie(device.accessToken)).expect(200);
      await request(app.getHttpServer())
        .get('/api/auth')
        .set('Cookie', cookie(otherUsersBrowser.accessToken))
        .expect(200);
    });
  });
});
