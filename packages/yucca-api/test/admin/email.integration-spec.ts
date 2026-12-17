import { EmailMessage, EmailRepository, EmailSendOptions } from '@common/server/email';
import { LoggerRepository, MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { EmailService } from 'src/services/email.service.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../../src/modules/admin.module.js';
import { newMetricServiceMock } from '../mocks.js';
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

const createCampaign = async (emails: string[], extra: object = {}, category = 'transactional') => {
  const { body } = await server()
    .post('/api/email/campaigns')
    .set('Cookie', authCookie)
    .send({
      category,
      subject: 'News',
      markdown: 'Hi {{name|there}}',
      audience: audience({ emails, ...extra }),
      expectedRecipientCount: emails.length + ('allUsers' in extra ? 1 : 0),
    })
    .expect(201);
  return body.campaign as { id: string };
};

describe('EmailController (e2e)', () => {
  const send = jest.fn((_message: EmailMessage) => Promise.resolve());
  const sendBatch = jest.fn((messages: EmailMessage[], _options?: EmailSendOptions) => {
    const rejected = messages.some((message) => message.to.includes('reject'));
    const unreachable = messages.some((message) => message.to.includes('timeout'));
    return Promise.resolve(
      messages.map((message) => {
        if (rejected) {
          return { to: message.to, errorCode: 422, message: 'Invalid recipient' };
        }
        if (unreachable) {
          return { to: message.to, errorCode: 1, message: 'fetch failed' };
        }
        return { to: message.to, errorCode: 0, message: `id-${message.to}` };
      }),
    );
  });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(AdminOidcRepository)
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

  describe('POST /email/audience with testing groups', () => {
    it('counts members a group grants the flag to, unless they opted out', async () => {
      const explicit = await testUtils.createTestingGroup('Bit-units pilots', { flags: ['bit-units'] });
      const experimental = await testUtils.createTestingGroup('Early adopters', { stage: 'experimental' });
      const beta = await testUtils.createTestingGroup('Beta testers', { stage: 'beta' });
      const flagged = await testUtils.createUser({ email: 'flagged@example.com' });
      const early = await testUtils.createUser({ email: 'early@example.com' });
      const betaOnly = await testUtils.createUser({ email: 'beta@example.com' });
      const optedOut = await testUtils.createUser({ email: 'opted-out@example.com' });
      await testUtils.createUser({ email: 'outsider@example.com' });
      await testUtils.addTestingGroupMember(explicit.id, flagged.id);
      await testUtils.addTestingGroupMember(experimental.id, early.id);
      await testUtils.addTestingGroupMember(beta.id, betaOnly.id);
      await testUtils.addTestingGroupMember(experimental.id, optedOut.id);
      await testUtils.setFeatureOverride(optedOut.id, 'bit-units', false);

      expect((await resolveAudience({ featureFlags: ['bit-units'] })).sort()).toEqual([
        'early@example.com',
        'flagged@example.com',
      ]);
      expect((await resolveAudience({ featureFlags: ['support-log-streaming'] })).sort()).toEqual([
        'early@example.com',
        'opted-out@example.com',
      ]);
    });
  });

  describe('campaigns', () => {
    it('refuses a send whose audience no longer matches the confirmed count', async () => {
      await server()
        .post('/api/email/campaigns')
        .set('Cookie', authCookie)
        .send({
          category: 'transactional',
          subject: 's',
          markdown: 'm',
          audience: audience({ emails: ['a@example.com'] }),
          expectedRecipientCount: 2,
        })
        .expect(409);
    });

    it('sends personalised batches, records a rejected batch and retries it', async () => {
      await testUtils.createUser({ email: 'alice@example.com', name: 'Alice' });

      const created = await createCampaign(['reject@example.com'], { allUsers: true });
      expect(created).toEqual(expect.objectContaining({ createdBy: 'admin@futo.org', recipientCount: 2 }));

      const campaign = await waitForCompletion(created.id);
      expect(campaign).toEqual(expect.objectContaining({ status: 'partial', sentCount: 0, failedCount: 2 }));
      const [messages, options] = sendBatch.mock.calls[0];
      expect(messages.find((message) => message.to === 'alice@example.com')?.htmlBody).toContain('Hi Alice');
      expect(options?.idempotencyKey).toMatch(new RegExp(`^campaign-${campaign.id}/`));

      const { body: failed } = await server()
        .get(`/api/email/campaigns/${campaign.id}/recipients?status=failed`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(failed.items.map((item: { email: string }) => item.email)).toEqual([
        'alice@example.com',
        'reject@example.com',
      ]);

      sendBatch.mockClear();
      await server().post(`/api/email/campaigns/${campaign.id}/retry`).set('Cookie', authCookie).expect(200);
      await waitForCompletion(campaign.id);
      expect(sendBatch.mock.calls[0][0].map((message) => message.to)).toEqual([
        'alice@example.com',
        'reject@example.com',
      ]);
      expect(sendBatch.mock.calls[0][1]?.idempotencyKey).not.toBe(options?.idempotencyKey);
    });

    it('retries only the failed batch of a multi-batch campaign', async () => {
      const good = Array.from({ length: 100 }, (_, i) => `a${String(i).padStart(3, '0')}@example.com`);
      const campaign = await createCampaign([...good, 'zreject@example.com']);

      expect(await waitForCompletion(campaign.id)).toEqual(
        expect.objectContaining({ status: 'partial', sentCount: 100, failedCount: 1 }),
      );

      sendBatch.mockClear();
      await server().post(`/api/email/campaigns/${campaign.id}/retry`).set('Cookie', authCookie).expect(200);
      await waitForCompletion(campaign.id);
      expect(sendBatch).toHaveBeenCalledTimes(1);
      expect(sendBatch.mock.calls[0][0].map((message) => message.to)).toEqual(['zreject@example.com']);

      const { body: list } = await server().get('/api/email/campaigns').set('Cookie', authCookie).expect(200);
      expect(list.items.map((item: { id: string }) => item.id)).toEqual([campaign.id]);
    });

    it('lets only the lease holder dispatch, across service instances', async () => {
      const campaign = await createCampaign(['reject@example.com']);
      await waitForCompletion(campaign.id);
      sendBatch.mockClear();
      expect(await app.get(EmailCampaignRepository).claim(campaign.id, 120)).toEqual(expect.any(String));

      const otherInstance = new EmailService(
        app.get(EmailCampaignRepository),
        app.get(EmailAudienceRepository),
        app.get(EmailSuppressionRepository),
        app.get(EmailRepository),
        app.get(LoggerRepository),
      );
      await expect(otherInstance.retryCampaign(campaign.id)).rejects.toThrow('still sending');
      await otherInstance.dispatch(campaign.id);
      expect(sendBatch).not.toHaveBeenCalled();

      await testUtils.expireCampaignLeases();
      await otherInstance.retryCampaign(campaign.id);
      await waitForCompletion(campaign.id);
      expect(sendBatch.mock.calls.map(([messages]) => messages.map((message) => message.to))).toEqual([
        ['reject@example.com'],
      ]);
    });

    it('admits only one of two concurrent retries on the same instance', async () => {
      const campaign = await createCampaign(['reject@example.com']);
      await waitForCompletion(campaign.id);
      sendBatch.mockClear();

      const service = app.get(EmailService);
      const outcomes = await Promise.allSettled([
        service.retryCampaign(campaign.id),
        service.retryCampaign(campaign.id),
      ]);
      expect(outcomes.map((outcome) => outcome.status).toSorted()).toEqual(['fulfilled', 'rejected']);

      await waitForCompletion(campaign.id);
      expect(sendBatch).toHaveBeenCalledTimes(1);
    });

    it('retries an ambiguously failed batch under its original idempotency key', async () => {
      const campaign = await createCampaign(['timeout@example.com']);
      expect(await waitForCompletion(campaign.id)).toEqual(expect.objectContaining({ failedCount: 1 }));
      const firstKey = sendBatch.mock.calls[0][1]?.idempotencyKey;

      await app.get(EmailService).retryCampaign(campaign.id);
      await waitForCompletion(campaign.id);
      expect(sendBatch).toHaveBeenCalledTimes(2);
      expect(sendBatch.mock.calls[1][1]?.idempotencyKey).toBe(firstKey);
    });

    it('resends an unfinished batch with its original idempotency key', async () => {
      const service = app.get(EmailService);
      const campaignRepository = app.get(EmailCampaignRepository);
      jest.spyOn(campaignRepository, 'recordOutcomes').mockRejectedValueOnce(new Error('database blip'));
      const logger = app.get(LoggerRepository);
      jest.spyOn(logger, 'error').mockImplementation(() => {});

      const campaign = await createCampaign(['x@example.com']);
      await waitForCompletion(campaign.id);
      const firstKey = sendBatch.mock.calls[0][1]?.idempotencyKey;

      await service.retryCampaign(campaign.id);
      await waitForCompletion(campaign.id);
      expect(sendBatch).toHaveBeenCalledTimes(2);
      expect(sendBatch.mock.calls[1][1]?.idempotencyKey).toBe(firstKey);
    });
  });
  describe('marketing and suppressions', () => {
    it('skips suppressed addresses and sends one-click unsubscribe headers', async () => {
      await server()
        .post('/api/email/suppressions')
        .set('Cookie', authCookie)
        .send({ email: 'Gone@Example.com' })
        .expect(201);

      const { body: resolved } = await server()
        .post('/api/email/audience')
        .set('Cookie', authCookie)
        .send({ audience: audience({ emails: ['gone@example.com', 'ok@example.com'] }), category: 'marketing' })
        .expect(200);
      expect(resolved).toEqual(expect.objectContaining({ count: 1, suppressedCount: 1 }));

      const campaign = await createCampaign(['ok@example.com'], {}, 'marketing');
      await waitForCompletion(campaign.id);

      const [[message]] = sendBatch.mock.calls[0];
      expect(message.tag).toBe('broadcast-marketing');
      expect(message.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      expect(message.htmlBody).toContain('/api/email/unsubscribe?token=');
    });

    it('marks recipients who unsubscribed after scheduling as suppressed', async () => {
      const { body } = await server()
        .post('/api/email/campaigns')
        .set('Cookie', authCookie)
        .send({
          category: 'marketing',
          subject: 'Later',
          markdown: 'News',
          audience: audience({ emails: ['late@example.com', 'stays@example.com'] }),
          expectedRecipientCount: 2,
          scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        })
        .expect(201);
      await server()
        .post('/api/email/suppressions')
        .set('Cookie', authCookie)
        .send({ email: 'late@example.com' })
        .expect(201);

      await testUtils.makeScheduledCampaignsDue();
      await app.get(EmailService).runDueCampaigns();
      const campaign = await waitForCompletion(body.campaign.id);

      expect(campaign).toEqual(expect.objectContaining({ status: 'sent', sentCount: 1, suppressedCount: 1 }));
      expect(sendBatch.mock.calls[0][0].map((message) => message.to)).toEqual(['stays@example.com']);
    });

    it('lists, filters and removes suppressions', async () => {
      const { body: created } = await server()
        .post('/api/email/suppressions')
        .set('Cookie', authCookie)
        .send({ email: 'a@example.com', reason: 'bounced', detail: 'mailbox gone' })
        .expect(201);
      expect(created.suppression).toEqual(
        expect.objectContaining({ email: 'a@example.com', reason: 'bounced', source: 'admin:admin@futo.org' }),
      );

      const { body: listed } = await server()
        .get('/api/email/suppressions?q=A@EX')
        .set('Cookie', authCookie)
        .expect(200);
      expect(listed.items.map((item: { email: string }) => item.email)).toEqual(['a@example.com']);

      await server().delete(`/api/email/suppressions/${created.suppression.id}`).set('Cookie', authCookie).expect(204);
      await server().delete(`/api/email/suppressions/${created.suppression.id}`).set('Cookie', authCookie).expect(404);
    });
  });

  describe('drafts and scheduling', () => {
    const saveDraft = async (body: object, id?: string) => {
      const call = id ? server().put(`/api/email/campaigns/${id}`) : server().post('/api/email/drafts');
      const response = await call.set('Cookie', authCookie).send(body);
      return response;
    };

    it('saves, edits, schedules, unschedules and deletes a draft', async () => {
      const { body: created } = await saveDraft({ markdown: 'wip', audience: audience() }).then((response) => {
        expect(response.status).toBe(201);
        return response;
      });
      const id = created.campaign.id as string;
      expect(created.campaign).toEqual(expect.objectContaining({ status: 'draft', category: null, subject: '' }));

      await server()
        .post(`/api/email/campaigns/${id}/send`)
        .set('Cookie', authCookie)
        .send({ expectedRecipientCount: 1 })
        .expect(400);

      const updated = await saveDraft(
        {
          category: 'transactional',
          subject: 'Maintenance',
          markdown: 'We will be down',
          audience: audience({ emails: ['a@example.com'] }),
        },
        id,
      );
      expect(updated.status).toBe(200);

      const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const { body: scheduled } = await server()
        .post(`/api/email/campaigns/${id}/send`)
        .set('Cookie', authCookie)
        .send({ expectedRecipientCount: 1, scheduledAt })
        .expect(200);
      expect(scheduled.campaign).toEqual(
        expect.objectContaining({ status: 'scheduled', recipientCount: 1, scheduledAt }),
      );
      expect((await saveDraft({ markdown: 'x', audience: audience() }, id)).status).toBe(409);

      const { body: drafts } = await server()
        .get('/api/email/campaigns?stage=scheduled')
        .set('Cookie', authCookie)
        .expect(200);
      expect(drafts.items.map((item: { id: string }) => item.id)).toEqual([id]);

      const { body: unscheduled } = await server()
        .post(`/api/email/campaigns/${id}/unschedule`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(unscheduled.campaign).toEqual(expect.objectContaining({ status: 'draft', recipientCount: 0 }));

      await server().delete(`/api/email/campaigns/${id}`).set('Cookie', authCookie).expect(204);
      await server().get(`/api/email/campaigns/${id}`).set('Cookie', authCookie).expect(404);
      expect(sendBatch).not.toHaveBeenCalled();
    });

    it('sends a scheduled draft once it is due, and refuses to delete it afterwards', async () => {
      const { body } = await saveDraft({
        category: 'transactional',
        subject: 'Due',
        markdown: 'Now',
        audience: audience({ emails: ['a@example.com'] }),
      });
      const id = body.campaign.id as string;
      await server()
        .post(`/api/email/campaigns/${id}/send`)
        .set('Cookie', authCookie)
        .send({ expectedRecipientCount: 1, scheduledAt: new Date(Date.now() + 60_000).toISOString() })
        .expect(200);

      await app.get(EmailService).runDueCampaigns();
      expect(sendBatch).not.toHaveBeenCalled();

      await testUtils.makeScheduledCampaignsDue();
      await app.get(EmailService).runDueCampaigns();
      expect(await waitForCompletion(id)).toEqual(expect.objectContaining({ status: 'sent', sentCount: 1 }));

      await server().delete(`/api/email/campaigns/${id}`).set('Cookie', authCookie).expect(409);
    });

    it('refuses a send time in the past', async () => {
      await server()
        .post('/api/email/campaigns')
        .set('Cookie', authCookie)
        .send({
          category: 'transactional',
          subject: 's',
          markdown: 'm',
          audience: audience({ emails: ['a@example.com'] }),
          expectedRecipientCount: 1,
          scheduledAt: new Date(Date.now() - 60_000).toISOString(),
        })
        .expect(400);
    });
  });
  describe('invite buttons', () => {
    it('sends each pending allowlist entry its own invite and marks it invited', async () => {
      await testUtils.createAllowlistEntry({ email: 'staged@example.com', inviteCode: 'STAGED0001' });
      await testUtils.createUser({ email: 'member@example.com', name: 'Member' });

      const { body: resolved } = await server()
        .post('/api/email/audience')
        .set('Cookie', authCookie)
        .send({ audience: audience({ allowlistPending: true, allUsers: true }) })
        .expect(200);
      expect(resolved).toEqual(expect.objectContaining({ count: 2, withoutInviteCount: 1 }));

      const send = (extra: object) =>
        server()
          .post('/api/email/campaigns')
          .set('Cookie', authCookie)
          .send({
            category: 'transactional',
            subject: 'You are in',
            markdown: 'Your code is {{inviteCode}}\n\n[Join the beta]({{inviteUrl}} "button")',
            ...extra,
          });

      await send({ audience: audience({ allowlistPending: true, allUsers: true }), expectedRecipientCount: 2 }).expect(
        400,
      );
      const { body } = await send({ audience: audience({ allowlistPending: true }), expectedRecipientCount: 1 }).expect(
        201,
      );
      await waitForCompletion(body.campaign.id);

      const [[message]] = sendBatch.mock.calls[0];
      expect(message.to).toBe('staged@example.com');
      expect(message.htmlBody).toContain('/login/invite?code=STAGED0001');
      expect(await testUtils.getAllowlistEntry('staged@example.com')).toEqual(
        expect.objectContaining({ invited: true, inviteEmailSentAt: expect.any(Date) }),
      );
    });
  });
  describe('review hardening', () => {
    it('refuses blank message bodies when creating a campaign', async () => {
      for (const markdown of ['', '   \n  ']) {
        await server()
          .post('/api/email/campaigns')
          .set('Cookie', authCookie)
          .send({
            category: 'transactional',
            subject: 's',
            markdown,
            audience: audience({ emails: ['a@example.com'] }),
            expectedRecipientCount: 1,
          })
          .expect(400);
      }
      expect(sendBatch).not.toHaveBeenCalled();
    });

    it('does not dispatch a campaign rescheduled into the future after it was selected', async () => {
      const repository = app.get(EmailCampaignRepository);
      const id = await repository.create(
        {
          stage: 'scheduled',
          scheduledAt: new Date(Date.now() + 60 * 60 * 1000),
          category: 'transactional',
          subject: 's',
          markdown: 'm',
          audience: audience() as never,
          createdBy: 'test',
          recipientCount: 0,
        },
        [],
      );

      expect(await repository.markDispatched(id)).toBe(false);
      const { body } = await server().get(`/api/email/campaigns/${id}`).set('Cookie', authCookie).expect(200);
      expect(body.campaign.status).toBe('scheduled');
    });

    it('refuses to finalize a draft edited after it was read', async () => {
      const repository = app.get(EmailCampaignRepository);
      const id = await repository.create(
        {
          stage: 'draft',
          category: 'transactional',
          subject: 's',
          markdown: 'm',
          audience: audience() as never,
          createdBy: 't',
          recipientCount: 0,
        },
        [],
      );
      const read = await repository.get(id);
      await repository.updateDraft(id, { subject: 'changed' });

      const recipient = { email: 'a@example.com', name: '', userId: null, inviteCode: null };
      expect(
        await repository.finalizeDraft(id, [recipient], {
          stage: 'dispatched',
          scheduledAt: null,
          revision: read!.revision,
        }),
      ).toBe(false);
      const fresh = await repository.get(id);
      expect(fresh).toEqual(
        expect.objectContaining({ stage: 'draft', recipientCount: 0, revision: read!.revision + 1 }),
      );
    });

    it('checks suppressions for audiences beyond the PostgreSQL parameter limit', async () => {
      await server()
        .post('/api/email/suppressions')
        .set('Cookie', authCookie)
        .send({ email: 'u69999@example.com' })
        .expect(201);
      const emails = Array.from({ length: 70_000 }, (_, i) => `u${i}@example.com`);

      const suppressed = await app.get(EmailSuppressionRepository).suppressedAmong(emails, ['unsubscribed']);

      expect([...suppressed]).toEqual(['u69999@example.com']);
    });
  });
});
