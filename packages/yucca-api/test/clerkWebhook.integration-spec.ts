import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Kysely } from 'kysely';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { apiEnv } from '../src/env.api.js';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { DB } from '../src/schema/index.js';
import { getKyselyConfig } from '../src/utils/database.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

const signWebhook = (body: string, id = 'msg_test', timestamp = String(Math.floor(Date.now() / 1000))) => {
  const key = Buffer.from(apiEnv.CLERK_WEBHOOK_SECRET.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` };
};

const userUpdated = (data: Record<string, unknown> = {}) => ({
  type: 'user.updated',
  data: {
    id: 'user_clerk',
    external_id: null,
    primary_email_address_id: 'idn_new',
    email_addresses: [
      { id: 'idn_old', email_address: 'old@example.com' },
      { id: 'idn_new', email_address: 'new@example.com' },
    ],
    first_name: 'Ada',
    last_name: 'Lovelace',
    updated_at: 1_766_000_000_000,
    ...data,
  },
});

describe('Clerk webhook (e2e)', () => {
  let app: INestApplication<App>;
  let db: Kysely<DB>;

  const profile = (sub: string) =>
    db.selectFrom('users').select(['name', 'email']).where('sub', '=', sub).executeTakeFirst();

  const post = (payload: object, headers?: Record<string, string>) => {
    const body = JSON.stringify(payload);
    return request(app.getHttpServer())
      .post('/api/webhooks/clerk')
      .set('Content-Type', 'application/json')
      .set(headers ?? signWebhook(body))
      .send(body);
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

  it('syncs the primary email and name of the user with that Clerk id', async () => {
    await testUtils.createUser('Old Name', 'old@example.com', 'user_clerk');

    await post(userUpdated()).expect(204);

    expect(await profile('user_clerk')).toEqual({ name: 'Ada Lovelace', email: 'new@example.com' });
  });

  it('falls back to the external id', async () => {
    await testUtils.createUser('Old Name', 'old@example.com', 'zitadel-sub');

    await post(userUpdated({ external_id: 'zitadel-sub', first_name: null, last_name: null })).expect(204);

    expect(await profile('zitadel-sub')).toEqual({ name: 'Old Name', email: 'new@example.com' });
  });

  it('ignores unknown users and other events', async () => {
    await testUtils.createUser('Old Name', 'old@example.com', 'user_clerk');

    await post(userUpdated({ id: 'user_unknown' })).expect(204);
    await post({ ...userUpdated(), type: 'user.created' }).expect(204);

    expect(await profile('user_clerk')).toEqual({ name: 'Old Name', email: 'old@example.com' });
  });

  it('keeps the newer profile when an older snapshot arrives late', async () => {
    await testUtils.createUser('Old Name', 'old@example.com', 'user_clerk');

    await post(userUpdated({ updated_at: 1_766_000_002_000 })).expect(204);
    await post(
      userUpdated({
        primary_email_address_id: 'idn_old',
        first_name: 'Old',
        last_name: 'Name',
        updated_at: 1_766_000_001_000,
      }),
    ).expect(204);

    expect(await profile('user_clerk')).toEqual({ name: 'Ada Lovelace', email: 'new@example.com' });
  });

  it('ignores a snapshot with the version already applied', async () => {
    await testUtils.createUser('Old Name', 'old@example.com', 'user_clerk');

    await post(userUpdated()).expect(204);
    await post(userUpdated({ primary_email_address_id: 'idn_old', first_name: 'Old', last_name: 'Name' })).expect(204);

    expect(await profile('user_clerk')).toEqual({ name: 'Ada Lovelace', email: 'new@example.com' });
  });

  it('ignores a snapshot without updated_at', async () => {
    await testUtils.createUser('Old Name', 'old@example.com', 'user_clerk');

    await post(userUpdated({ updated_at: undefined })).expect(204);

    expect(await profile('user_clerk')).toEqual({ name: 'Old Name', email: 'old@example.com' });
  });

  it('rejects an unsigned or tampered request', async () => {
    await testUtils.createUser('Old Name', 'old@example.com', 'user_clerk');

    await post(userUpdated(), { 'svix-id': 'msg', 'svix-timestamp': '1', 'svix-signature': 'v1,AAAA' }).expect(401);
    await post(userUpdated(), signWebhook(JSON.stringify(userUpdated({ id: 'user_other' })))).expect(401);

    expect(await profile('user_clerk')).toEqual({ name: 'Old Name', email: 'old@example.com' });
  });
});
