import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { TicketAction } from 'src/enum.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/app.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

describe('ConnectionController (e2e)', () => {
  let app: INestApplication<App>;
  let user: { id: string };
  let session: { id: string; accessToken: string };
  let connection: { id: string };

  const cookie = () => `yucca-access-token=${session.accessToken}`;

  const listedIds = async () => {
    const { body } = await request(app.getHttpServer()).get('/api/connections').set('Cookie', cookie()).expect(200);
    return body.connections.map(({ id }: { id: string }) => id);
  };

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

  describe('GET /connections', () => {
    it('lists the default connection for everyone', async () => {
      const { body } = await request(app.getHttpServer()).get('/api/connections').set('Cookie', cookie()).expect(200);

      expect(body.connections).toEqual([
        expect.objectContaining({ id: connection.id, type: 'immich', name: 'Immich', repositoryCount: 0 }),
      ]);
    });

    it('includes repository counts', async () => {
      await testUtils.createRepository(user.id);

      const { body } = await request(app.getHttpServer()).get('/api/connections').set('Cookie', cookie()).expect(200);
      expect(body.connections[0].repositoryCount).toBe(1);
    });
  });

  describe('POST /connections', () => {
    it('lets anyone create additional immich instances (no flag)', async () => {
      const { body } = await request(app.getHttpServer())
        .post('/api/connections')
        .set('Cookie', cookie())
        .send({ type: 'immich', name: 'second-server' })
        .expect(201);

      expect(body.connection).toMatchObject({ type: 'immich', name: 'second-server', repositoryCount: 0 });
    });

    it('lets anyone create a standalone connection (no flag)', async () => {
      const { body } = await request(app.getHttpServer())
        .post('/api/connections')
        .set('Cookie', cookie())
        .send({ type: 'standalone', name: 'nas' })
        .expect(201);

      expect(body.connection).toMatchObject({ type: 'standalone', name: 'nas', repositoryCount: 0 });
    });

    it('403s creating a restic connection without connection-restic', async () => {
      await request(app.getHttpServer())
        .post('/api/connections')
        .set('Cookie', cookie())
        .send({ type: 'restic', name: 'manual' })
        .expect(403);
    });

    it('creates a restic connection when connection-restic is on', async () => {
      await testUtils.setFeatureOverride(user.id, 'connection-restic', true);

      const { body } = await request(app.getHttpServer())
        .post('/api/connections')
        .set('Cookie', cookie())
        .send({ type: 'restic', name: 'manual' })
        .expect(201);

      expect(body.connection).toMatchObject({ type: 'restic', name: 'manual', repositoryCount: 0 });
    });

    it('rejects unknown connection types', async () => {
      await request(app.getHttpServer())
        .post('/api/connections')
        .set('Cookie', cookie())
        .send({ type: 'winamp', name: 'nope' })
        .expect(400);
    });
  });

  describe('PATCH /connections/:id', () => {
    it('renames a connection', async () => {
      const instance = await testUtils.createConnection(user.id, 'immich', 'laptop');

      await request(app.getHttpServer())
        .patch(`/api/connections/${instance.id}`)
        .set('Cookie', cookie())
        .send({ name: 'desktop' })
        .expect(204);

      const { body } = await request(app.getHttpServer()).get('/api/connections').set('Cookie', cookie()).expect(200);
      expect(body.connections).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: instance.id, type: 'immich', name: 'desktop' })]),
      );
    });

    it.each([{}, { name: 42 }, { name: '' }, { name: '   ' }, { name: 'x'.repeat(121) }, { name: 'a\u0000b' }])(
      'rejects an invalid body %j',
      async (dto) => {
        await request(app.getHttpServer())
          .patch(`/api/connections/${connection.id}`)
          .set('Cookie', cookie())
          .send(dto)
          .expect(400);

        const { body } = await request(app.getHttpServer()).get('/api/connections').set('Cookie', cookie()).expect(200);
        expect(body.connections[0].name).toBe('Immich');
      },
    );

    it('trims the new name', async () => {
      await request(app.getHttpServer())
        .patch(`/api/connections/${connection.id}`)
        .set('Cookie', cookie())
        .send({ name: '  Family photos  ' })
        .expect(204);

      const { body } = await request(app.getHttpServer()).get('/api/connections').set('Cookie', cookie()).expect(200);
      expect(body.connections[0].name).toBe('Family photos');
    });

    it('404s for a missing connection', async () => {
      await request(app.getHttpServer())
        .patch(`/api/connections/${randomUUID()}`)
        .set('Cookie', cookie())
        .send({ name: 'desktop' })
        .expect(404);
    });

    it("refuses to rename other users' connections", async () => {
      const other = await testUtils.createUser('other', 'other@example.com', 'other-sub');

      await request(app.getHttpServer())
        .patch(`/api/connections/${other.connection.id}`)
        .set('Cookie', cookie())
        .send({ name: 'hijacked' })
        .expect(401);

      const { body } = await request(app.getHttpServer())
        .get('/api/connections')
        .set('Cookie', `yucca-access-token=${other.session.accessToken}`)
        .expect(200);
      expect(body.connections[0].name).toBe('Immich');
    });

    it('rejects unauthenticated requests', async () => {
      await request(app.getHttpServer())
        .patch(`/api/connections/${connection.id}`)
        .send({ name: 'desktop' })
        .expect(401);
    });
  });

  describe('DELETE /connections/:id', () => {
    const signIn = async (connectionId: string) => {
      const { accessToken } = await testUtils.createSession(user.id, connectionId);
      return `yucca-access-token=${accessToken}`;
    };

    it('reports how many devices are signed in to each connection', async () => {
      await signIn(connection.id);

      const { body } = await request(app.getHttpServer()).get('/api/connections').set('Cookie', cookie()).expect(200);
      expect(body.connections).toEqual([expect.objectContaining({ id: connection.id, sessionCount: 1 })]);
    });

    it('deletes the empty default when it duplicates a real Immich connection', async () => {
      const instance = await testUtils.createConnection(user.id, 'immich', 'photos.example.com');
      await testUtils.createRepositoryForConnection(user.id, instance.id);
      await signIn(instance.id);

      await request(app.getHttpServer())
        .delete(`/api/connections/${connection.id}`)
        .set('Cookie', cookie())
        .expect(204);

      await expect(listedIds()).resolves.toEqual([instance.id]);
    });

    it('refuses to delete a connection that owns repositories', async () => {
      const instance = await testUtils.createConnection(user.id, 'immich', 'laptop');
      await testUtils.createRepositoryForConnection(user.id, instance.id);

      await request(app.getHttpServer()).delete(`/api/connections/${instance.id}`).set('Cookie', cookie()).expect(400);
    });

    it('refuses to delete a connection a device is signed in to', async () => {
      const instance = await testUtils.createConnection(user.id, 'macos', 'studio');
      await signIn(instance.id);

      await request(app.getHttpServer()).delete(`/api/connections/${instance.id}`).set('Cookie', cookie()).expect(409);

      await expect(listedIds()).resolves.toContain(instance.id);
    });

    it('signs out every device and deletes the connection when forced', async () => {
      const instance = await testUtils.createConnection(user.id, 'macos', 'studio');
      const device = await signIn(instance.id);
      await signIn(instance.id);

      await request(app.getHttpServer())
        .delete(`/api/connections/${instance.id}?force=true`)
        .set('Cookie', cookie())
        .expect(204);

      await expect(listedIds()).resolves.toEqual([connection.id]);
      await request(app.getHttpServer()).get('/api/connections').set('Cookie', device).expect(401);
    });

    it('still refuses to force-delete a connection that owns repositories', async () => {
      const instance = await testUtils.createConnection(user.id, 'macos', 'studio');
      await testUtils.createRepositoryForConnection(user.id, instance.id);
      await signIn(instance.id);

      await request(app.getHttpServer())
        .delete(`/api/connections/${instance.id}?force=true`)
        .set('Cookie', cookie())
        .expect(400);

      await expect(listedIds()).resolves.toContain(instance.id);
    });

    it('treats force=false as unforced', async () => {
      const instance = await testUtils.createConnection(user.id, 'macos', 'studio');
      await signIn(instance.id);

      await request(app.getHttpServer())
        .delete(`/api/connections/${instance.id}?force=false`)
        .set('Cookie', cookie())
        .expect(409);
    });

    it('refuses to force-delete a connection whose device was seen recently', async () => {
      const instance = await testUtils.createConnection(user.id, 'standalone', 'standalone-7c9e6679');
      await signIn(instance.id);
      await testUtils.setConnectionLastSeen(instance.id, new Date());

      const { body } = await request(app.getHttpServer())
        .delete(`/api/connections/${instance.id}?force=true`)
        .set('Cookie', cookie())
        .expect(409);

      expect(body.message).toContain('in use by a running instance');
      await expect(listedIds()).resolves.toContain(instance.id);
    });

    it('reports a recently seen signed-in connection as in use', async () => {
      const instance = await testUtils.createConnection(user.id, 'standalone', 'standalone-7c9e6679');
      await signIn(instance.id);
      await testUtils.setConnectionLastSeen(instance.id, new Date());

      const { body } = await request(app.getHttpServer()).get('/api/connections').set('Cookie', cookie()).expect(200);
      expect(body.connections).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: connection.id, inUse: false }),
          expect.objectContaining({ id: instance.id, inUse: true }),
        ]),
      );
    });

    it('force-deletes a recently seen connection once the sign-out is confirmed', async () => {
      const instance = await testUtils.createConnection(user.id, 'standalone', 'standalone-7c9e6679');
      await signIn(instance.id);
      await testUtils.setConnectionLastSeen(instance.id, new Date());

      await request(app.getHttpServer())
        .delete(`/api/connections/${instance.id}?force=true&confirmInUse=true`)
        .set('Cookie', cookie())
        .expect(204);

      await expect(listedIds()).resolves.toEqual([connection.id]);
    });

    it('force-deletes a connection whose device has not been seen for a while', async () => {
      const instance = await testUtils.createConnection(user.id, 'standalone', 'standalone-7c9e6679');
      await signIn(instance.id);
      await testUtils.setConnectionLastSeen(instance.id, new Date(Date.now() - 60 * 60 * 1000));

      await request(app.getHttpServer())
        .delete(`/api/connections/${instance.id}?force=true`)
        .set('Cookie', cookie())
        .expect(204);

      await expect(listedIds()).resolves.toEqual([connection.id]);
    });

    it('lets a recently seen device delete its own connection', async () => {
      const instance = await testUtils.createConnection(user.id, 'macos', 'studio');
      const device = await signIn(instance.id);
      await testUtils.setConnectionLastSeen(instance.id, new Date());

      await request(app.getHttpServer()).delete(`/api/connections/${instance.id}`).set('Cookie', device).expect(204);
    });

    it('lets a device delete its own connection', async () => {
      const instance = await testUtils.createConnection(user.id, 'macos', 'studio');
      const device = await signIn(instance.id);
      await signIn(instance.id);

      await request(app.getHttpServer()).delete(`/api/connections/${instance.id}`).set('Cookie', device).expect(204);

      await expect(listedIds()).resolves.toEqual([connection.id]);
    });

    it('deletes an empty connection', async () => {
      const instance = await testUtils.createConnection(user.id, 'immich', 'laptop');

      await request(app.getHttpServer()).delete(`/api/connections/${instance.id}`).set('Cookie', cookie()).expect(204);

      await expect(listedIds()).resolves.toEqual([connection.id]);
    });

    it("404s for other users' connections", async () => {
      const other = await testUtils.createUser('other', 'other@example.com', 'other-sub');

      await request(app.getHttpServer())
        .delete(`/api/connections/${other.connection.id}`)
        .set('Cookie', cookie())
        .expect(401);
    });
  });

  describe('DELETE /connections/:id/with-backups', () => {
    let instance: { id: string };

    beforeEach(async () => {
      instance = await testUtils.createConnection(user.id, 'macos', 'studio');
    });

    const deleteWithBackups = (ticket: { id: string; token: string }) =>
      request(app.getHttpServer())
        .delete(`/api/connections/${instance.id}/with-backups?ticketId=${ticket.id}`)
        .set('Cookie', `yucca-ticket-token=${ticket.token}`);

    it('deletes the connection, its repositories and its sessions, auditing each repository', async () => {
      const first = await testUtils.createRepositoryForConnection(user.id, instance.id, 'Documents');
      const second = await testUtils.createRepositoryForConnection(user.id, instance.id, 'Photos');
      const kept = await testUtils.createRepository(user.id);
      await testUtils.createSession(user.id, instance.id);
      const ticket = await testUtils.createActiveConnectionTicket(user.id, instance.id);

      await deleteWithBackups(ticket).expect(204);

      await expect(testUtils.getRepository(first.id)).resolves.toBeUndefined();
      await expect(testUtils.getRepository(second.id)).resolves.toBeUndefined();
      await expect(testUtils.getRepository(kept.id)).resolves.toBeDefined();
      await expect(testUtils.getSessionsByUserId(user.id)).resolves.toEqual([
        expect.objectContaining({ id: session.id }),
      ]);
      const audit = await testUtils.getAuditLog();
      expect(audit).toHaveLength(2);
      expect(audit).toEqual(
        expect.arrayContaining(
          [first, second].map((repository) =>
            expect.objectContaining({
              action: 'repository.delete',
              userId: user.id,
              detail: {
                ticket: { id: ticket.id, validAt: ticket.validAt!.toISOString() },
                repository: expect.objectContaining({ id: repository.id, connectionId: instance.id }),
              },
            }),
          ),
        ),
      );
    });

    it('deletes a connection that holds no repositories', async () => {
      const ticket = await testUtils.createActiveConnectionTicket(user.id, instance.id);

      await deleteWithBackups(ticket).expect(204);

      await expect(listedIds()).resolves.not.toContain(instance.id);
      await expect(testUtils.getAuditLog()).resolves.toEqual([]);
    });

    it('refuses when a repository becomes write-only while the deletion runs', async () => {
      const repository = await testUtils.createRepositoryForConnection(user.id, instance.id, 'Vault');
      const ticket = await testUtils.createActiveConnectionTicket(user.id, instance.id);
      const commitWriteOnce = await testUtils.enableWriteOnceUncommitted(repository.id);

      const deletion = deleteWithBackups(ticket).then((response) => response);
      await testUtils.waitForLockWaiter();
      await commitWriteOnce();

      expect((await deletion).status).toBe(400);
      await expect(testUtils.getRepository(repository.id)).resolves.toEqual(expect.objectContaining({ worm: true }));
      await expect(listedIds()).resolves.toContain(instance.id);
    });

    it('refuses, and deletes nothing, while a repository is write-only', async () => {
      const repository = await testUtils.createRepositoryForConnection(user.id, instance.id, 'Vault', true);
      const ticket = await testUtils.createActiveConnectionTicket(user.id, instance.id);

      await deleteWithBackups(ticket).expect(400);

      await expect(testUtils.getRepository(repository.id)).resolves.toBeDefined();
      await expect(testUtils.getAuditLog()).resolves.toEqual([]);
    });

    it('refuses without a confirmed ticket', async () => {
      await request(app.getHttpServer())
        .delete(`/api/connections/${instance.id}/with-backups?ticketId=00000000-0000-0000-0000-000000000000`)
        .set('Cookie', cookie())
        .expect(403);
    });

    it('refuses a ticket confirmed for another connection', async () => {
      const other = await testUtils.createConnection(user.id, 'macos', 'laptop');
      const ticket = await testUtils.createActiveConnectionTicket(user.id, other.id);

      await deleteWithBackups(ticket).expect(403);
    });

    it('refuses a repository ticket', async () => {
      const repository = await testUtils.createRepositoryForConnection(user.id, instance.id);
      const ticket = await testUtils.createActiveTicket(user.id, repository.id, TicketAction.DeleteRepository);

      await deleteWithBackups(ticket).expect(403);
    });
  });

  describe('POST /connections/:id/adopt', () => {
    const adopt = (connectionId: string, repositoryIds: string[]) =>
      request(app.getHttpServer())
        .post(`/api/connections/${connectionId}/adopt`)
        .set('Cookie', cookie())
        .send({ repositoryIds })
        .expect(200);

    it('re-parents default-connection repositories', async () => {
      const repository = await testUtils.createRepository(user.id);
      const instance = await testUtils.createConnection(user.id, 'immich', 'laptop');

      const { body: adopted } = await adopt(instance.id, [repository.id]);
      expect(adopted).toEqual({ adopted: [repository.id], skipped: [] });

      const { body } = await request(app.getHttpServer())
        .get(`/api/repository/${repository.id}`)
        .set('Cookie', cookie())
        .expect(200);
      expect(body.repository.connectionId).toBe(instance.id);
      expect(body.repository.connectionType).toBe('immich');
    });

    it('re-parents repositories from another connection of the same type', async () => {
      const previous = await testUtils.createConnection(user.id, 'standalone', '7ead4b32354b');
      const current = await testUtils.createConnection(user.id, 'standalone', 'standalone-7c9e6679');
      const repository = await testUtils.createRepositoryForConnection(user.id, previous.id);

      await adopt(current.id, [repository.id]);

      const { body } = await request(app.getHttpServer())
        .get(`/api/repository/${repository.id}`)
        .set('Cookie', cookie())
        .expect(200);
      expect(body.repository.connectionId).toBe(current.id);
    });

    it('moves the rest of the batch and lists the repositories it skipped', async () => {
      const previous = await testUtils.createConnection(user.id, 'standalone', '7ead4b32354b');
      const restic = await testUtils.createConnection(user.id, 'restic', 'restic');
      const current = await testUtils.createConnection(user.id, 'standalone', 'standalone-7c9e6679');
      const first = await testUtils.createRepositoryForConnection(user.id, previous.id, 'Documents');
      const second = await testUtils.createRepositoryForConnection(user.id, previous.id, 'Photos');
      const foreignType = await testUtils.createRepositoryForConnection(user.id, restic.id, 'Manual');
      const missing = randomUUID();

      const { body } = await adopt(current.id, [first.id, foreignType.id, missing, second.id]);

      expect(body).toEqual({
        adopted: [first.id, second.id],
        skipped: [
          { id: foreignType.id, reason: 'OTHER_CONNECTION_TYPE' },
          { id: missing, reason: 'NOT_FOUND' },
        ],
      });
      await expect(testUtils.getRepository(first.id)).resolves.toMatchObject({ connectionId: current.id });
      await expect(testUtils.getRepository(second.id)).resolves.toMatchObject({ connectionId: current.id });
      await expect(testUtils.getRepository(foreignType.id)).resolves.toMatchObject({ connectionId: restic.id });
    });

    it('adopts a repository requested with an uppercase id', async () => {
      const previous = await testUtils.createConnection(user.id, 'standalone', '7ead4b32354b');
      const current = await testUtils.createConnection(user.id, 'standalone', 'standalone-7c9e6679');
      const repository = await testUtils.createRepositoryForConnection(user.id, previous.id);

      const { body } = await adopt(current.id, [repository.id.toUpperCase()]);

      expect(body).toEqual({ adopted: [repository.id], skipped: [] });
      await expect(testUtils.getRepository(repository.id)).resolves.toMatchObject({ connectionId: current.id });
    });

    it('does not create an Immich connection for a user without one', async () => {
      await request(app.getHttpServer())
        .delete(`/api/connections/${connection.id}`)
        .set('Cookie', cookie())
        .expect(204);
      const previous = await testUtils.createConnection(user.id, 'standalone', '7ead4b32354b');
      const current = await testUtils.createConnection(user.id, 'standalone', 'standalone-7c9e6679');
      const repository = await testUtils.createRepositoryForConnection(user.id, previous.id);

      await adopt(current.id, [repository.id]);

      const connections = await testUtils.getConnectionsByUserId(user.id);
      expect(connections.map(({ type }) => type)).toEqual(['standalone', 'standalone']);
    });

    it("skips other users' repositories as not found", async () => {
      const other = await testUtils.createUser('other', 'other@example.com', 'other-sub');
      const foreign = await testUtils.createRepository(other.user.id);
      const instance = await testUtils.createConnection(user.id, 'immich', 'laptop');

      const { body } = await adopt(instance.id, [foreign.id]);

      expect(body).toEqual({ adopted: [], skipped: [{ id: foreign.id, reason: 'NOT_FOUND' }] });
      await expect(testUtils.getRepository(foreign.id)).resolves.toMatchObject({
        connectionId: other.connection.id,
      });
    });

    it("refuses to adopt into other users' connections", async () => {
      const other = await testUtils.createUser('other', 'other@example.com', 'other-sub');
      const repository = await testUtils.createRepository(user.id);

      await request(app.getHttpServer())
        .post(`/api/connections/${other.connection.id}/adopt`)
        .set('Cookie', cookie())
        .send({ repositoryIds: [repository.id] })
        .expect(401);
    });
  });
});
