import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { ApiTokenScope } from 'src/enum.js';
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

      await request(app.getHttpServer()).get('/api/auth').set('Authorization', bearer(secret)).expect(200);

      const { body } = await request(app.getHttpServer()).get('/api/api-tokens').set('Cookie', cookie()).expect(200);
      expect(body.tokens[0]).toEqual(expect.objectContaining({ lastUsedAt: expect.any(String) }));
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

    it('leaves other bearer values to the session cookie', async () => {
      await request(app.getHttpServer())
        .get('/api/sessions')
        .set('Authorization', bearer('not-an-api-token'))
        .set('Cookie', cookie())
        .expect(200);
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
