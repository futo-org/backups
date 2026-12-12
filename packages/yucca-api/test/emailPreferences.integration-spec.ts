import { signUnsubscribeToken } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Kysely } from 'kysely';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { apiEnv } from '../src/env.api.js';
import { env } from '../src/env.js';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { DB } from '../src/schema/index.js';
import { getKyselyConfig } from '../src/utils/database.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

const signWebhook = (body: string, id = 'msg_test', timestamp = String(Math.floor(Date.now() / 1000))) => {
  const key = Buffer.from(apiEnv.RESEND_WEBHOOK_SECRET.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` };
};

describe('Email preferences (e2e)', () => {
  let app: INestApplication<App>;
  let db: Kysely<DB>;

  const token = (email: string) => signUnsubscribeToken(email, env.EMAIL_UNSUBSCRIBE_SECRET);
  const reasons = async (email: string) =>
    (await db.selectFrom('emailSuppressions').select('reason').where('email', '=', email).execute())
      .map((row) => row.reason)
      .toSorted();

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .compile();

    app = moduleFixture.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('/api');
    await app.init();

    db = new Kysely<DB>(getKyselyConfig());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  beforeEach(async () => {
    await testUtils.resetDatabase();
  });

  describe('unsubscribe links', () => {
    it('redirects GET to the confirmation page without unsubscribing', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/email/unsubscribe')
        .query({ token: token('a@example.com') })
        .expect(302);

      expect(response.headers.location).toBe(`/unsubscribe?token=${encodeURIComponent(token('a@example.com'))}`);
      expect(await reasons('a@example.com')).toEqual([]);
    });

    it('unsubscribes on a one-click POST and reports the subscription state', async () => {
      await request(app.getHttpServer())
        .post('/api/email/unsubscribe')
        .query({ token: token('A@Example.com') })
        .type('form')
        .send('List-Unsubscribe=One-Click')
        .expect(200);

      expect(await reasons('a@example.com')).toEqual(['unsubscribed']);
      const { body } = await request(app.getHttpServer())
        .get('/api/email/subscription')
        .query({ token: token('a@example.com') })
        .expect(200);
      expect(body).toEqual({ email: 'a@example.com', subscribed: false, bounced: false });
    });

    it('resubscribes, clearing unsubscribes and complaints but never bounces', async () => {
      await db
        .insertInto('emailSuppressions')
        .values(
          (['unsubscribed', 'complained', 'bounced'] as const).map((reason) => ({
            email: 'a@example.com',
            reason,
            source: 'test',
          })),
        )
        .execute();

      await request(app.getHttpServer())
        .post('/api/email/resubscribe')
        .query({ token: token('a@example.com') })
        .expect(204);

      expect(await reasons('a@example.com')).toEqual(['bounced']);
      const { body } = await request(app.getHttpServer())
        .get('/api/email/subscription')
        .query({ token: token('a@example.com') })
        .expect(200);
      expect(body).toEqual({ email: 'a@example.com', subscribed: false, bounced: true });
    });

    it('rejects a forged token', async () => {
      const forged = `${Buffer.from('victim@example.com').toString('base64url')}.${token('me@example.com').split('.')[1]}`;
      await request(app.getHttpServer()).post('/api/email/unsubscribe').query({ token: forged }).expect(400);
      expect(await reasons('victim@example.com')).toEqual([]);
    });
  });

  describe('POST /webhooks/resend', () => {
    const post = (payload: object, headers?: Record<string, string>) => {
      const body = JSON.stringify(payload);
      return request(app.getHttpServer())
        .post('/api/webhooks/resend')
        .set('Content-Type', 'application/json')
        .set(headers ?? signWebhook(body))
        .send(body);
    };

    it('records spam complaints and permanent bounces', async () => {
      await post({ type: 'email.complained', data: { to: ['Spam@Example.com'] } }).expect(204);
      await post({
        type: 'email.bounced',
        data: { to: ['gone@example.com'], bounce: { type: 'Permanent', message: 'mailbox does not exist' } },
      }).expect(204);
      await post({ type: 'email.bounced', data: { to: ['full@example.com'], bounce: { type: 'Temporary' } } }).expect(
        204,
      );
      await post({ type: 'email.delivered', data: { to: ['ok@example.com'] } }).expect(204);

      expect(await reasons('spam@example.com')).toEqual(['complained']);
      expect(await reasons('gone@example.com')).toEqual(['bounced']);
      expect(await reasons('full@example.com')).toEqual([]);
      expect(await reasons('ok@example.com')).toEqual([]);
    });

    it('rejects an unsigned or tampered request', async () => {
      const payload = { type: 'email.complained', data: { to: ['x@example.com'] } };
      await post(payload, { 'svix-id': 'msg', 'svix-timestamp': '1', 'svix-signature': 'v1,AAAA' }).expect(401);
      await post(payload, signWebhook(JSON.stringify({ ...payload, type: 'email.delivered' }))).expect(401);
      expect(await reasons('x@example.com')).toEqual([]);
    });
  });
});
