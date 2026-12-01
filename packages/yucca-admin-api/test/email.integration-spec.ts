import { EmailMessage, EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { OidcRepository } from 'src/repositories/oidc.repository.js';
import { EmailService } from 'src/services/email.service.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/app.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

const authCookie = ['yucca-admin-sub=admin', 'yucca-admin-access-token=token'];

const audience = (overrides: object = {}) => ({ ...overrides });

let app: INestApplication<App>;

const server = () => request(app.getHttpServer());

const resolveAudience = async (body: object) => {
  const response = await server()
    .post('/api/email/audience')
    .set('Cookie', authCookie)
    .send({ audience: audience(body) })
    .expect(200);
  return (response.body.sample as Array<{ email: string }>).map((recipient) => recipient.email);
};

const waitForCompletion = async (id: string) => {
  for (let attempt = 0; attempt < 50; attempt++) {
    const { body } = await server().get(`/api/email/campaigns/${id}`).set('Cookie', authCookie).expect(200);
    if (body.campaign.status !== 'sending') {
      return body.campaign;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('campaign never finished');
};

describe('EmailController (e2e)', () => {
  const send = jest.fn((_message: EmailMessage) => Promise.resolve());
  const sendBatch = jest.fn((messages: EmailMessage[]) =>
    Promise.resolve(
      messages.map((message) =>
        message.to.startsWith('reject')
          ? { to: message.to, errorCode: 422, message: 'Invalid recipient' }
          : { to: message.to, errorCode: 0, message: `id-${message.to}` },
      ),
    ),
  );

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(OidcRepository)
      .useValue({
        onModuleInit: jest.fn(),
        fetchUserInfo: jest.fn().mockResolvedValue({ sub: 'admin', email: 'admin@futo.org' } as never),
      })
      .overrideProvider(EmailRepository)
      .useValue({ send, sendBatch })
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
    send.mockClear();
    sendBatch.mockClear();
  });

  it('requires authentication', async () => {
    await server().post('/api/email/preview').send({ subject: 's', markdown: 'm' }).expect(401);
    await server().get('/api/email/campaigns').expect(401);
  });

  describe('POST /email/preview', () => {
    it('returns the rendered email', async () => {
      const { body } = await server()
        .post('/api/email/preview')
        .set('Cookie', authCookie)
        .send({ subject: 'Hello {{name}}', markdown: '**Bold** news' })
        .expect(200);

      expect(body.subject).toBe('Hello Ada Lovelace');
      expect(body.html).toContain('Bold</strong>');
      expect(body.text).toContain('Bold news');
    });
  });

  describe('POST /email/test', () => {
    it('sends a single personalised email', async () => {
      await server()
        .post('/api/email/test')
        .set('Cookie', authCookie)
        .send({ subject: 'Hi {{name|admin}}', markdown: 'Test', to: 'me@futo.org' })
        .expect(204);

      expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: 'me@futo.org', subject: 'Hi admin' }));
    });
  });

  describe('POST /email/audience', () => {
    it('resolves each segment against the database', async () => {
      const alice = await testUtils.createUser({ email: 'alice@example.com', name: 'Alice' });
      const bob = await testUtils.createUser({ email: 'bob@example.com', name: 'Bob', disabled: true });
      const carol = await testUtils.createUser({ email: 'carol@example.com', name: 'Carol' });
      await testUtils.createConnection(carol.id, { type: 'restic', name: 'restic' });
      await testUtils.setFeatureOverride(alice.id, 'connection-restic', true);
      await testUtils.createAllowlistEntry({ email: 'waiting@example.com', invited: true });
      await testUtils.createAllowlistEntry({ email: 'alice@example.com', invited: true });

      expect(await resolveAudience({ allUsers: true })).toEqual(['alice@example.com', 'carol@example.com']);
      expect(await resolveAudience({ allUsers: true, includeDisabled: true })).toHaveLength(3);
      expect(await resolveAudience({ userIds: [bob.id] })).toEqual(['bob@example.com']);
      expect(await resolveAudience({ featureFlags: ['connection-restic'] })).toEqual(['alice@example.com']);
      expect(await resolveAudience({ connectionTypes: ['restic'] })).toEqual(['carol@example.com']);
      expect(await resolveAudience({ allowlistPending: true })).toEqual(['waiting@example.com']);
      expect(await resolveAudience({ emails: ['ALICE@example.com', 'new@example.com'] })).toEqual([
        'alice@example.com',
        'new@example.com',
      ]);
    });
  });

  describe('campaigns', () => {
    it('sends, records outcomes, lists recipients and retries failures', async () => {
      await testUtils.createUser({ email: 'alice@example.com', name: 'Alice' });

      await server()
        .post('/api/email/campaigns')
        .set('Cookie', authCookie)
        .send({
          subject: 'News',
          markdown: 'Hi {{name|there}}',
          audience: audience({ allUsers: true, emails: ['reject@example.com'] }),
          expectedRecipientCount: 3,
        })
        .expect(409);

      const { body: created } = await server()
        .post('/api/email/campaigns')
        .set('Cookie', authCookie)
        .send({
          subject: 'News',
          markdown: 'Hi {{name|there}}',
          audience: audience({ allUsers: true, emails: ['reject@example.com'] }),
          expectedRecipientCount: 2,
        })
        .expect(201);

      expect(created.campaign).toEqual(
        expect.objectContaining({ subject: 'News', createdBy: 'admin@futo.org', recipientCount: 2 }),
      );

      const campaign = await waitForCompletion(created.campaign.id);
      expect(campaign).toEqual(expect.objectContaining({ status: 'partial', sentCount: 1, failedCount: 1 }));
      expect(sendBatch.mock.calls[0][0].find((message) => message.to === 'alice@example.com')?.htmlBody).toContain(
        'Hi Alice',
      );

      const { body: failed } = await server()
        .get(`/api/email/campaigns/${campaign.id}/recipients?status=failed`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(failed.items).toEqual([
        expect.objectContaining({ email: 'reject@example.com', status: 'failed', error: '422: Invalid recipient' }),
      ]);

      const { body: list } = await server().get('/api/email/campaigns').set('Cookie', authCookie).expect(200);
      expect(list.items.map((item: { id: string }) => item.id)).toEqual([campaign.id]);

      sendBatch.mockClear();
      await server().post(`/api/email/campaigns/${campaign.id}/retry`).set('Cookie', authCookie).expect(200);
      await waitForCompletion(campaign.id);
      expect(sendBatch).toHaveBeenCalledTimes(1);
      expect(sendBatch.mock.calls[0][0].map((message) => message.to)).toEqual(['reject@example.com']);
    });

    it('resumes an interrupted campaign', async () => {
      const service = app.get(EmailService);
      jest.spyOn(service, 'dispatch').mockResolvedValueOnce();

      const { body } = await server()
        .post('/api/email/campaigns')
        .set('Cookie', authCookie)
        .send({
          subject: 's',
          markdown: 'm',
          audience: audience({ emails: ['x@example.com'] }),
          expectedRecipientCount: 1,
        })
        .expect(201);
      expect(body.campaign.status).toBe('interrupted');

      await server().post(`/api/email/campaigns/${body.campaign.id}/retry`).set('Cookie', authCookie).expect(200);
      const resumed = await waitForCompletion(body.campaign.id);
      expect(resumed.status).toBe('sent');
    });
  });
});
