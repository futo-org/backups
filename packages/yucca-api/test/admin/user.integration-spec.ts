import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingInactiveReason, BillingProviderName, BillingStatus } from 'src/schema/enum.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../../src/modules/admin.module.js';
import { FakeBillingProvider } from '../fakeBillingProvider.js';
import { newMetricServiceMock } from '../mocks.js';
import { testUtils } from './testUtils.js';

const authCookie = ['yucca-admin-sub=admin', 'yucca-admin-access-token=token'];

const list = async (app: INestApplication<App>, query: string) => {
  const { body } = await request(app.getHttpServer()).get(`/api/user?${query}`).set('Cookie', authCookie).expect(200);
  return body as { items: { name: string }[]; nextCursor: string | null };
};

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

describe('UserController (e2e)', () => {
  let app: INestApplication<App>;
  let provider: FakeBillingProvider;

  const liftWait = (id: string, body: Record<string, string>) =>
    request(app.getHttpServer()).post(`/api/user/${id}/family/rejoin-wait/lift`).set('Cookie', authCookie).send(body);

  const staffPost = (path: string, body: Record<string, unknown>) =>
    request(app.getHttpServer()).post(`/api/user/${path}`).set('Cookie', authCookie).send(body);

  const subscribe = async () => {
    const user = await testUtils.createUser();
    const local = await testUtils.createSubscription(user.id, BillingProviderName.Fake);
    provider.subscriptions.set(local.providerSubscriptionId, {
      providerSubscriptionId: local.providerSubscriptionId,
      providerPriceId: 'price_1',
      providerCustomerId: `cus_${user.id}`,
      sub: user.sub,
      route: local.route,
      status: BillingStatus.Active,
      inactiveReason: null,
      paymentFailing: false,
      currency: 'usd',
      startedAt: local.startedAt,
      currentPeriodStart: local.currentPeriodStart,
      currentPeriodEnd: local.currentPeriodEnd,
      cancelAt: null,
      endedAt: null,
      billingCountry: null,
    });

    return { user, local };
  };

  const getSubscription = async (id: string) => {
    const { body } = await request(app.getHttpServer())
      .get(`/api/user/${id}/billing`)
      .set('Cookie', authCookie)
      .expect(200);

    return body.billing.subscription;
  };

  beforeAll(async () => {
    provider = new FakeBillingProvider();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(BillingProviderRepository)
      .useValue(provider)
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
          deletionRequestedAt: null,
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

  describe('POST /user/:id/account-deletion', () => {
    it('disables the user, revokes their sessions and schedules the deletion', async () => {
      const user = await testUtils.createUser();
      const session = await testUtils.createSession(user.id);

      await request(app.getHttpServer())
        .post(`/api/user/${user.id}/account-deletion`)
        .set('Cookie', authCookie)
        .send({ reason: 'GDPR request', deleteFromAuthProvider: false })
        .expect(204);

      const { body } = await request(app.getHttpServer())
        .get(`/api/user/${user.id}`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(body.user).toEqual(expect.objectContaining({ disabled: true, deletionRequestedAt: expect.any(String) }));
      await expect(testUtils.getSession(session.id)).resolves.toBeUndefined();

      await request(app.getHttpServer())
        .patch(`/api/user/${user.id}`)
        .set('Cookie', authCookie)
        .send({ disabled: false })
        .expect(409);
    });

    it('refuses the auth provider deletion while Clerk is not configured', async () => {
      const user = await testUtils.createUser();

      await request(app.getHttpServer())
        .post(`/api/user/${user.id}/account-deletion`)
        .set('Cookie', authCookie)
        .send({ reason: 'GDPR request', deleteFromAuthProvider: true })
        .expect(501);

      const { body } = await request(app.getHttpServer())
        .get(`/api/user/${user.id}`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(body.user).toEqual(expect.objectContaining({ disabled: false, deletionRequestedAt: null }));
    });
  });

  describe('DELETE /user/:id', () => {
    it('deletes a user with no repositories', async () => {
      const user = await testUtils.createUser();

      await request(app.getHttpServer()).delete(`/api/user/${user.id}`).set('Cookie', authCookie).expect(204);
      await expect(testUtils.getUser(user.id)).resolves.toBeUndefined();
    });

    it("ends the owner's and members' family stays but keeps them for billing", async () => {
      const owner = await testUtils.createUser();
      const member = await testUtils.createUser();
      const other = await testUtils.createUser();
      await testUtils.createFamilyStay(owner.id, owner.id);
      await testUtils.createFamilyStay(member.id, owner.id);
      await testUtils.createFamilyStay(other.id, other.id);

      await request(app.getHttpServer()).delete(`/api/user/${owner.id}`).set('Cookie', authCookie).expect(204);

      const stays = await testUtils.getFamilyStays([owner.id, member.id, other.id]);
      expect(Object.fromEntries(stays.map(({ userId, leftAt }) => [userId, leftAt !== null]))).toEqual({
        [owner.id]: true,
        [member.id]: true,
        [other.id]: false,
      });
    });

    it('refuses to delete a user that still owns repositories', async () => {
      const user = await testUtils.createUser();
      await testUtils.createRepository(user.id);

      await request(app.getHttpServer()).delete(`/api/user/${user.id}`).set('Cookie', authCookie).expect(409);
      await expect(testUtils.getUser(user.id)).resolves.toBeTruthy();
    });

    it('refuses to delete a user whose subscription is still open', async () => {
      const user = await testUtils.createUser();
      await testUtils.createSubscription(user.id);

      await request(app.getHttpServer()).delete(`/api/user/${user.id}`).set('Cookie', authCookie).expect(409);
      await expect(testUtils.getUser(user.id)).resolves.toBeTruthy();
    });

    it('refuses to delete a user whose checkout can still start a subscription', async () => {
      const user = await testUtils.createUser();
      await testUtils.createCheckout(user.id);

      await request(app.getHttpServer()).delete(`/api/user/${user.id}`).set('Cookie', authCookie).expect(409);
      await expect(testUtils.getUser(user.id)).resolves.toBeTruthy();
    });
  });

  describe('GET /user/:id/billing', () => {
    it('requires administrator authentication', async () => {
      const user = await testUtils.createUser({ name: 'Customer' });
      await request(app.getHttpServer()).get(`/api/user/${user.id}/billing`).expect(401);
    });

    it('shows staff the days whose usage Stripe has not received yet', async () => {
      const customer = await testUtils.createUser({ name: 'Customer', email: 'customer@example.test' });
      const subscription = await testUtils.createSubscription(customer.id);
      await testUtils.createFailedUsageReport(subscription.id, customer.id);

      const { body } = await request(app.getHttpServer())
        .get(`/api/user/${customer.id}/billing`)
        .set('Cookie', authCookie)
        .expect(200);

      expect(body.billing.usage).toEqual([
        {
          day: '2026-12-01T00:00:00.000Z',
          megabyteMonths: 1,
          reportedAt: null,
          reportAttempts: 3,
          lastReportError: 'Stripe is unavailable',
        },
      ]);
    });

    it('shows the selected user’s billing status without exposing another customer', async () => {
      const customer = await testUtils.createUser({ name: 'Customer', email: 'customer@example.test' });
      const other = await testUtils.createUser({ name: 'Other', email: 'other@example.test' });
      const selected = await testUtils.createSubscription(customer.id);
      const unrelated = await testUtils.createSubscription(other.id);
      await testUtils.createBillingEvent(selected.id);
      await testUtils.createBillingEvent(unrelated.id);

      const { body } = await request(app.getHttpServer())
        .get(`/api/user/${customer.id}/billing`)
        .set('Cookie', authCookie)
        .expect(200);

      expect(body).toEqual({
        billing: {
          provider: 'stripe',
          providerCustomerId: `cus_${customer.id}`,
          subscription: {
            status: 'active',
            route: 'provider_merchant',
            currentPeriodEnd: expect.any(String),
            cancelAt: null,
            endedAt: null,
          },
          usage: [],
          statements: [],
          statusChanges: [],
          providerEvents: [
            {
              providerEventId: `evt_${selected.id}`,
              type: 'customer.subscription.updated',
              occurredAt: '2026-12-02T12:00:00.000Z',
            },
          ],
        },
      });
    });
  });

  describe('staff billing operations', () => {
    it('requires administrator authentication', async () => {
      const { user } = await subscribe();

      await request(app.getHttpServer())
        .post(`/api/user/${user.id}/billing/resync`)
        .send({ reason: 'Customer request' })
        .expect(401);
    });

    it('refuses an operation without a reason, and records nothing', async () => {
      const { user } = await subscribe();

      await staffPost(`${user.id}/billing/cancel`, { reason: ' ', immediately: true }).expect(400);

      expect(await getSubscription(user.id)).toMatchObject({ status: BillingStatus.Active, endedAt: null });
      await expect(testUtils.getAuditLog(user.id)).resolves.toEqual([]);
    });

    it('says so when the user has no billing customer', async () => {
      const user = await testUtils.createUser();

      await staffPost(`${user.id}/billing/resync`, { reason: 'Customer request' }).expect(404);
    });

    it('schedules cancellation and records who did it and why', async () => {
      const { user, local } = await subscribe();

      await staffPost(`${user.id}/billing/cancel`, { reason: 'Customer request', immediately: false }).expect(204);

      expect(await getSubscription(user.id)).toMatchObject({
        status: BillingStatus.Active,
        cancelAt: local.currentPeriodEnd.toISOString(),
      });
      await expect(testUtils.getAuditLog(user.id)).resolves.toEqual([
        expect.objectContaining({
          action: 'billing.admin',
          detail: { staffSub: 'admin', reason: 'Customer request', billingAction: 'cancel_at_period_end' },
        }),
      ]);
    });

    it('ends a subscription immediately', async () => {
      const { user } = await subscribe();

      await staffPost(`${user.id}/billing/cancel`, { reason: 'Fraud', immediately: true }).expect(204);

      expect(await getSubscription(user.id)).toMatchObject({
        status: BillingStatus.Inactive,
        endedAt: expect.any(String),
      });
    });

    it('undoes a scheduled cancellation', async () => {
      const { user } = await subscribe();
      await staffPost(`${user.id}/billing/cancel`, { reason: 'Customer request', immediately: false }).expect(204);

      await staffPost(`${user.id}/billing/reactivate`, { reason: 'Changed their mind' }).expect(204);

      expect(await getSubscription(user.id)).toMatchObject({ status: BillingStatus.Active, cancelAt: null });
    });

    it('refuses to cancel a subscription that has already ended', async () => {
      const { user } = await subscribe();
      await staffPost(`${user.id}/billing/cancel`, { reason: 'Fraud', immediately: true }).expect(204);

      await staffPost(`${user.id}/billing/cancel`, { reason: 'Fraud', immediately: true }).expect(409);
    });

    it('re-syncs the subscription from the provider', async () => {
      const { user, local } = await subscribe();
      Object.assign(provider.subscriptions.get(local.providerSubscriptionId)!, {
        status: BillingStatus.Inactive,
        inactiveReason: BillingInactiveReason.Cancelled,
        endedAt: new Date(),
      });

      await staffPost(`${user.id}/billing/resync`, { reason: 'Customer says it ended' }).expect(204);

      expect(await getSubscription(user.id)).toMatchObject({ status: BillingStatus.Inactive });
    });

    it("returns the customer's page at the provider", async () => {
      const { user } = await subscribe();

      const { body } = await staffPost(`${user.id}/billing/provider-url`, { reason: 'Check a refund' }).expect(200);

      expect(body).toEqual({ url: `https://example.test/customers/cus_${user.id}` });
    });

    it('resends a finalised statement', async () => {
      const { user, local } = await subscribe();
      await testUtils.createStatement(local.id, 'in_1', 'paid');
      provider.invoices.set('in_1', {
        providerInvoiceId: 'in_1',
        providerSubscriptionId: local.providerSubscriptionId,
        status: 'paid',
        periodStart: new Date('2026-11-01T00:00:00Z'),
        periodEnd: new Date('2026-12-01T00:00:00Z'),
        megabyteMonths: 1,
        subtotal: 1,
        tax: 0,
        total: 1,
        currency: 'usd',
        documentUrl: null,
        paidAt: null,
      });

      await staffPost(`${user.id}/billing/statements/in_1/resend`, { reason: 'Lost the email' }).expect(204);

      expect(provider.resentStatements).toContain('in_1');
      await expect(testUtils.getAuditLog(user.id)).resolves.toEqual([
        expect.objectContaining({
          detail: { staffSub: 'admin', reason: 'Lost the email', billingAction: 'resend_statement', invoiceId: 'in_1' },
        }),
      ]);
    });

    it('refuses to resend a draft statement', async () => {
      const { user, local } = await subscribe();
      await testUtils.createStatement(local.id, 'in_draft', 'draft');

      await staffPost(`${user.id}/billing/statements/in_draft/resend`, { reason: 'Lost the email' }).expect(409);

      expect(provider.resentStatements).not.toContain('in_draft');
    });
  });

  describe('POST /user/:id/family/rejoin-wait/lift', () => {
    it('requires authentication', async () => {
      const user = await testUtils.createUser();

      await request(app.getHttpServer())
        .post(`/api/user/${user.id}/family/rejoin-wait/lift`)
        .send({ reason: 'Left by mistake' })
        .expect(401);
    });

    it('lifts the wait and records who did it and why', async () => {
      const owner = await testUtils.createUser();
      const user = await testUtils.createUser();
      await testUtils.createFamilyStay(user.id, owner.id, daysAgo(2));

      const before = await request(app.getHttpServer())
        .get(`/api/user/${user.id}/family`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(before.body.rejoinAvailableAt).toEqual(expect.any(String));
      await liftWait(user.id, { reason: 'Left by mistake' }).expect(204);
      const after = await request(app.getHttpServer())
        .get(`/api/user/${user.id}/family`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(after.body.rejoinAvailableAt).toBeNull();

      const [stay] = await testUtils.getFamilyStays([user.id]);
      expect(stay.waitLiftedAt).toEqual(expect.any(Date));
      await expect(testUtils.getAuditLog(user.id)).resolves.toEqual([
        expect.objectContaining({
          action: 'family.lift-wait',
          detail: { staffSub: 'admin', reason: 'Left by mistake' },
        }),
      ]);
    });

    it('refuses without a reason', async () => {
      const owner = await testUtils.createUser();
      const user = await testUtils.createUser();
      await testUtils.createFamilyStay(user.id, owner.id, daysAgo(2));

      await liftWait(user.id, { reason: ' ' }).expect(400);

      const [stay] = await testUtils.getFamilyStays([user.id]);
      expect(stay.waitLiftedAt).toBeNull();
    });

    it('says so when the user is not waiting, and records nothing', async () => {
      const owner = await testUtils.createUser();
      const user = await testUtils.createUser();
      await testUtils.createFamilyStay(user.id, owner.id, daysAgo(31));

      await liftWait(user.id, { reason: 'Left by mistake' }).expect(409);

      await expect(testUtils.getAuditLog(user.id)).resolves.toEqual([]);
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
