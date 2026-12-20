import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { ApiTokenScope } from 'src/enum.js';
import { ApiTokenRepository } from 'src/repositories/apiToken.repository.js';
import { MAX_API_TOKENS_PER_USER } from 'src/services/api/apiToken.service.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

const bearer = (secret: string) => `Bearer ${secret}`;

describe('ApiTokenController (e2e)', () => {
  let app: INestApplication<App>;
  let user: { id: string };
  let session: { id: string; accessToken: string };

  const cookie = (accessToken = session.accessToken) => `yucca-access-token=${accessToken}`;

  const createToken = async (
    scopes: ApiTokenScope[],
    { accessToken = session.accessToken, expiresAt = null as string | null } = {},
  ) => {
    const { body } = await request(app.getHttpServer())
      .post('/api/api-tokens')
      .set('Cookie', cookie(accessToken))
      .send({ name: 'script', scopes, expiresAt })
      .expect(201);
    return body as { token: { id: string; prefix: string }; secret: string };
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
    ({ user, session } = await testUtils.createUser());
  });

  describe('POST /api-tokens', () => {
    it('returns the secret once and lists the token without it', async () => {
      const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
      const { token, secret } = await createToken([ApiTokenScope.RepositoriesRead], { expiresAt });

      expect(secret).toMatch(/^fbt_[0-9a-f]{64}$/);
      expect(token.prefix).toBe(secret.slice(0, 12));

      const { body } = await request(app.getHttpServer()).get('/api/api-tokens').set('Cookie', cookie()).expect(200);

      expect(body.tokens).toEqual([
        {
          id: token.id,
          name: 'script',
          prefix: token.prefix,
          scopes: [ApiTokenScope.RepositoriesRead],
          createdAt: expect.any(String),
          expiresAt,
          lastUsedAt: null,
          lastUsedIp: null,
        },
      ]);
      expect(JSON.stringify(body)).not.toContain(secret);
    });

    it('allows only one of two concurrent creations at the limit', async () => {
      await testUtils.createApiTokens(user.id, MAX_API_TOKENS_PER_USER - 1);

      const create = () =>
        request(app.getHttpServer())
          .post('/api/api-tokens')
          .set('Cookie', cookie())
          .send({ name: 'race', scopes: [ApiTokenScope.AccountRead], expiresAt: null });
      const statuses = (await Promise.all([create(), create()])).map(({ status }) => status).sort();

      expect(statuses).toEqual([201, 400]);
      expect(await testUtils.countApiTokens(user.id)).toBe(MAX_API_TOKENS_PER_USER);
    });

    it('rejects an expiration date in the past', async () => {
      await request(app.getHttpServer())
        .post('/api/api-tokens')
        .set('Cookie', cookie())
        .send({ name: 'old', scopes: [ApiTokenScope.AccountRead], expiresAt: '2020-01-01T00:00:00.000Z' })
        .expect(400);
    });

    it('rejects unknown scopes', async () => {
      await request(app.getHttpServer())
        .post('/api/api-tokens')
        .set('Cookie', cookie())
        .send({ name: 'admin', scopes: ['admin:write'], expiresAt: null })
        .expect(400);
    });
  });

  describe('authenticating with a token', () => {
    it('identifies the user without a session', async () => {
      const { token, secret } = await createToken([ApiTokenScope.AccountRead]);

      const { body } = await request(app.getHttpServer())
        .get('/api/auth')
        .set('Authorization', bearer(secret))
        .expect(200);

      expect(body).toEqual(
        expect.objectContaining({
          id: user.id,
          sessionId: null,
          apiTokenId: token.id,
          scopes: [ApiTokenScope.AccountRead],
        }),
      );
    });

    it('records when and where the token was last used', async () => {
      const { secret } = await createToken([ApiTokenScope.AccountRead]);

      await request(app.getHttpServer())
        .get('/api/auth')
        .set('Authorization', bearer(secret))
        .set('X-Forwarded-For', '203.0.113.7')
        .expect(200);

      const { body } = await request(app.getHttpServer()).get('/api/api-tokens').set('Cookie', cookie()).expect(200);
      expect(body.tokens[0]).toEqual(
        expect.objectContaining({ lastUsedAt: expect.any(String), lastUsedIp: '203.0.113.7' }),
      );
    });

    it('looks a token up once across requests while it is cached', async () => {
      const { secret } = await createToken([ApiTokenScope.AccountRead]);
      const getByHash = jest.spyOn(app.get(ApiTokenRepository), 'getByHash');

      try {
        await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(200);
        await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(200);

        expect(getByHash).toHaveBeenCalledTimes(1);
      } finally {
        getByHash.mockRestore();
      }
    });

    it('allows routes within its scopes, with write implying read', async () => {
      const { secret } = await createToken([ApiTokenScope.ConnectionsWrite]);

      await request(app.getHttpServer()).get('/api/connections').set('Authorization', bearer(secret)).expect(200);
    });

    it('forbids routes outside its scopes', async () => {
      const { secret } = await createToken([ApiTokenScope.RepositoriesRead]);

      const { body } = await request(app.getHttpServer())
        .get('/api/connections')
        .set('Authorization', bearer(secret))
        .expect(403);

      expect(body.message).toContain(ApiTokenScope.ConnectionsRead);
    });

    it('forbids session-only routes whatever its scopes', async () => {
      const { secret } = await createToken(Object.values(ApiTokenScope));

      await request(app.getHttpServer()).get('/api/sessions').set('Authorization', bearer(secret)).expect(403);
      await request(app.getHttpServer()).get('/api/api-tokens').set('Authorization', bearer(secret)).expect(403);
      await request(app.getHttpServer())
        .post('/api/api-tokens')
        .set('Authorization', bearer(secret))
        .send({ name: 'escalate', scopes: [ApiTokenScope.AccountRead], expiresAt: null })
        .expect(403);
    });

    it('rejects an unknown token', async () => {
      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer('fbt_unknown')).expect(401);
    });

    it('rejects an expired token', async () => {
      const { token, secret } = await createToken([ApiTokenScope.AccountRead]);
      await testUtils.expireApiToken(token.id);

      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(401);
    });

    it('rejects a cached token once it expires', async () => {
      const expiresAt = new Date(Date.now() + 60_000);
      const { secret } = await createToken([ApiTokenScope.AccountRead], { expiresAt: expiresAt.toISOString() });
      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(200);

      const now = jest.spyOn(Date, 'now').mockReturnValue(expiresAt.getTime() + 1000);
      try {
        await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(401);
      } finally {
        now.mockRestore();
      }
    });

    it('leaves other bearer values to the session cookie', async () => {
      await request(app.getHttpServer())
        .get('/api/sessions')
        .set('Authorization', bearer('not-an-api-token'))
        .set('Cookie', cookie())
        .expect(200);
    });
  });

  describe('PATCH /api-tokens/:id', () => {
    it('renames the token and keeps it working', async () => {
      const { token, secret } = await createToken([ApiTokenScope.AccountRead]);

      const { body } = await request(app.getHttpServer())
        .patch(`/api/api-tokens/${token.id}`)
        .set('Cookie', cookie())
        .send({ name: '  nightly export ' })
        .expect(200);

      expect(body).toEqual(expect.objectContaining({ id: token.id, name: 'nightly export', prefix: token.prefix }));
      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(200);
    });

    it("404s another user's token", async () => {
      const other = await testUtils.createUser('bar', 'bar@example.com', 'bar');
      const { token } = await createToken([ApiTokenScope.AccountRead], { accessToken: other.session.accessToken });

      await request(app.getHttpServer())
        .patch(`/api/api-tokens/${token.id}`)
        .set('Cookie', cookie())
        .send({ name: 'mine now' })
        .expect(404);
    });

    it('cannot be reached with an API token', async () => {
      const { token, secret } = await createToken(Object.values(ApiTokenScope));

      await request(app.getHttpServer())
        .patch(`/api/api-tokens/${token.id}`)
        .set('Authorization', bearer(secret))
        .send({ name: 'renamed' })
        .expect(403);
    });
  });

  describe('POST /api-tokens/:id/rotate', () => {
    it('replaces the secret, keeping the name and scopes', async () => {
      const { token, secret } = await createToken([ApiTokenScope.ConnectionsWrite]);
      await request(app.getHttpServer()).get('/api/connections').set('Authorization', bearer(secret)).expect(200);
      const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();

      const { body } = await request(app.getHttpServer())
        .post(`/api/api-tokens/${token.id}/rotate`)
        .set('Cookie', cookie())
        .send({ expiresAt })
        .expect(200);

      expect(body.secret).toMatch(/^fbt_[0-9a-f]{64}$/);
      expect(body.secret).not.toBe(secret);
      expect(body.token).toEqual(
        expect.objectContaining({
          id: token.id,
          name: 'script',
          prefix: body.secret.slice(0, 12),
          scopes: [ApiTokenScope.ConnectionsWrite],
          expiresAt,
          lastUsedAt: null,
          lastUsedIp: null,
        }),
      );
      await request(app.getHttpServer()).get('/api/connections').set('Authorization', bearer(secret)).expect(401);
      await request(app.getHttpServer()).get('/api/connections').set('Authorization', bearer(body.secret)).expect(200);
    });

    it('revives an expired token', async () => {
      const { token } = await createToken([ApiTokenScope.AccountRead]);
      await testUtils.expireApiToken(token.id);

      const { body } = await request(app.getHttpServer())
        .post(`/api/api-tokens/${token.id}/rotate`)
        .set('Cookie', cookie())
        .send({ expiresAt: null })
        .expect(200);

      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(body.secret)).expect(200);
    });

    it('rejects an expiration date in the past', async () => {
      const { token } = await createToken([ApiTokenScope.AccountRead]);

      await request(app.getHttpServer())
        .post(`/api/api-tokens/${token.id}/rotate`)
        .set('Cookie', cookie())
        .send({ expiresAt: '2020-01-01T00:00:00.000Z' })
        .expect(400);
    });

    it("404s another user's token and leaves it working", async () => {
      const other = await testUtils.createUser('bar', 'bar@example.com', 'bar');
      const { token, secret } = await createToken([ApiTokenScope.AccountRead], {
        accessToken: other.session.accessToken,
      });

      await request(app.getHttpServer())
        .post(`/api/api-tokens/${token.id}/rotate`)
        .set('Cookie', cookie())
        .send({ expiresAt: null })
        .expect(404);
      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(200);
    });

    it('cannot be reached with an API token', async () => {
      const { token, secret } = await createToken(Object.values(ApiTokenScope));

      await request(app.getHttpServer())
        .post(`/api/api-tokens/${token.id}/rotate`)
        .set('Authorization', bearer(secret))
        .send({ expiresAt: null })
        .expect(403);
    });
  });

  describe('DELETE /api-tokens/:id', () => {
    it('stops the token working at once', async () => {
      const { token, secret } = await createToken([ApiTokenScope.AccountRead]);
      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(200);

      await request(app.getHttpServer()).delete(`/api/api-tokens/${token.id}`).set('Cookie', cookie()).expect(204);

      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(401);
    });

    it("404s another user's token", async () => {
      const other = await testUtils.createUser('bar', 'bar@example.com', 'bar');
      const { token, secret } = await createToken([ApiTokenScope.AccountRead], {
        accessToken: other.session.accessToken,
      });

      await request(app.getHttpServer()).delete(`/api/api-tokens/${token.id}`).set('Cookie', cookie()).expect(404);
      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(200);
    });

    it('404s an unknown token', async () => {
      await request(app.getHttpServer()).delete(`/api/api-tokens/${randomUUID()}`).set('Cookie', cookie()).expect(404);
    });
  });
});
