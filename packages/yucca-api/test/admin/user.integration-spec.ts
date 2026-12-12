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

const list = async (app: INestApplication<App>, query: string) => {
  const { body } = await request(app.getHttpServer()).get(`/api/user?${query}`).set('Cookie', authCookie).expect(200);
  return body as { items: { name: string }[]; nextCursor: string | null };
};

describe('UserController (e2e)', () => {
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

  describe('GET /user', () => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).get('/api/user').expect(401);
    });

    it('lists users', async () => {
      const alice = await testUtils.createUser({ name: 'alice' });
      const bob = await testUtils.createUser({ name: 'bob' });

      const { body } = await request(app.getHttpServer()).get('/api/user').set('Cookie', authCookie).expect(200);

      expect(body.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: alice.id, name: 'alice', disabled: false }),
          expect.objectContaining({ id: bob.id, name: 'bob' }),
        ]),
      );
      expect(body.nextCursor).toBeNull();
    });

    it('paginates with limit and returns a cursor', async () => {
      await testUtils.createUser();
      await testUtils.createUser();
      await testUtils.createUser();

      const { body } = await request(app.getHttpServer())
        .get('/api/user?limit=2')
        .set('Cookie', authCookie)
        .expect(200);

      expect(body.items).toHaveLength(2);
      expect(body.nextCursor).toEqual(expect.any(String));

      const { body: page2 } = await request(app.getHttpServer())
        .get(`/api/user?limit=2&cursor=${body.nextCursor}`)
        .set('Cookie', authCookie)
        .expect(200);

      expect(page2.items).toHaveLength(1);
      expect(page2.nextCursor).toBeNull();
    });
  });

  describe('GET /user sorting', () => {
    beforeEach(async () => {
      await testUtils.createUser({ name: 'old', email: 'c@example.test', createdAt: new Date('2026-01-01') });
      await testUtils.createUser({ name: 'mid', email: 'a@example.test', createdAt: new Date('2026-02-01') });
      await testUtils.createUser({ name: 'new', email: 'b@example.test', createdAt: new Date('2026-03-01') });
    });

    it('defaults to newest first', async () => {
      const { items } = await list(app, '');
      expect(items.map((user) => user.name)).toEqual(['new', 'mid', 'old']);
    });

    it('sorts oldest first across cursor pages', async () => {
      const first = await list(app, 'sort=createdAt&order=asc&limit=2');
      const second = await list(app, `sort=createdAt&order=asc&limit=2&cursor=${first.nextCursor}`);
      expect([...first.items, ...second.items].map((user) => user.name)).toEqual(['old', 'mid', 'new']);
      expect(second.nextCursor).toBeNull();
    });

    it('sorts by email', async () => {
      const { items } = await list(app, 'sort=email&order=asc');
      expect(items.map((user) => user.name)).toEqual(['mid', 'new', 'old']);
    });
  });

  describe('GET /user/:id', () => {
    it('returns a single user', async () => {
      const user = await testUtils.createUser({ name: 'carol' });

      const { body } = await request(app.getHttpServer())
        .get(`/api/user/${user.id}`)
        .set('Cookie', authCookie)
        .expect(200);

      expect(body).toEqual({
        discordLink: null,
        user: {
          id: user.id,
          sub: user.sub,
          name: 'carol',
          email: user.email,
          disabled: false,
          createdAt: expect.any(String),
        },
      });
    });
  });

  describe('PATCH /user/:id', () => {
    it('disables a user and revokes their sessions', async () => {
      const user = await testUtils.createUser();
      const session = await testUtils.createSession(user.id);

      const { body } = await request(app.getHttpServer())
        .patch(`/api/user/${user.id}`)
        .set('Cookie', authCookie)
        .send({ disabled: true })
        .expect(200);

      expect(body.user).toEqual(expect.objectContaining({ id: user.id, disabled: true }));
      await expect(testUtils.getSession(session.id)).resolves.toBeUndefined();
    });

    it('re-enables a disabled user', async () => {
      const user = await testUtils.createUser({ disabled: true });

      const { body } = await request(app.getHttpServer())
        .patch(`/api/user/${user.id}`)
        .set('Cookie', authCookie)
        .send({ disabled: false })
        .expect(200);

      expect(body.user.disabled).toBe(false);
    });
  });

  describe('DELETE /user/:id', () => {
    it('deletes a user with no repositories', async () => {
      const user = await testUtils.createUser();

      await request(app.getHttpServer()).delete(`/api/user/${user.id}`).set('Cookie', authCookie).expect(204);
      await expect(testUtils.getUser(user.id)).resolves.toBeUndefined();
    });

    it('refuses to delete a user that still owns repositories', async () => {
      const user = await testUtils.createUser();
      await testUtils.createRepository(user.id);

      await request(app.getHttpServer()).delete(`/api/user/${user.id}`).set('Cookie', authCookie).expect(409);
      await expect(testUtils.getUser(user.id)).resolves.toBeTruthy();
    });
  });

  describe('GET /user/:id/support-log-sessions', () => {
    it('requires authentication', async () => {
      const user = await testUtils.createUser();

      await request(app.getHttpServer()).get(`/api/user/${user.id}/support-log-sessions`).expect(401);
    });

    it("lists only that user's sessions, newest first", async () => {
      const alice = await testUtils.createUser();
      const bob = await testUtils.createUser();
      const connection = await testUtils.createConnection(alice.id);
      const older = await testUtils.createSupportLogSession(alice.id, {
        createdAt: new Date('2026-10-27T10:00:00.000Z'),
      });
      const newer = await testUtils.createSupportLogSession(alice.id, {
        connectionId: connection.id,
        createdAt: new Date('2026-10-27T11:00:00.000Z'),
        lineCount: 3_000_000_000,
        byteCount: 42,
        batchCount: 2,
        droppedLineCount: 1,
        lastBatchAt: new Date('2026-10-27T11:05:00.000Z'),
        finishedAt: new Date('2026-10-27T11:06:00.000Z'),
      });
      await testUtils.createSupportLogSession(bob.id);

      const { body } = await request(app.getHttpServer())
        .get(`/api/user/${alice.id}/support-log-sessions`)
        .set('Cookie', authCookie)
        .expect(200);

      expect(body.sessions.map(({ id }: { id: string }) => id)).toEqual([newer.id, older.id]);
      expect(body.sessions[0]).toMatchObject({
        userId: alice.id,
        connectionId: connection.id,
        lineCount: 3_000_000_000,
        byteCount: 42,
        batchCount: 2,
        droppedLineCount: 1,
        lastBatchAt: '2026-10-27T11:05:00.000Z',
        finishedAt: '2026-10-27T11:06:00.000Z',
      });
      expect(body.sessions[1]).toMatchObject({
        connectionId: null,
        lineCount: 0,
        lastBatchAt: null,
        finishedAt: null,
        clientVersion: null,
      });
    });
  });
});
