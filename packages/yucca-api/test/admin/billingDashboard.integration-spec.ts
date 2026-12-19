import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { env } from 'src/env.js';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingInactiveReason, BillingNoticeKind, BillingProviderName, BillingStatus } from 'src/schema/enum.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../../src/modules/admin.module.js';
import { FakeBillingProvider } from '../fakeBillingProvider.js';
import { newMetricServiceMock } from '../mocks.js';
import { testUtils } from './testUtils.js';

const authCookie = ['yucca-admin-sub=admin', 'yucca-admin-access-token=token'];

const DAY = 86_400_000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY);
const utcDay = (days: number) => new Date(`${daysFromNow(days).toISOString().slice(0, 10)}T00:00:00.000Z`);

const subscribe = async (email: string) => {
  const user = await testUtils.createUser({ email });
  const subscription = await testUtils.createSubscription(user.id, BillingProviderName.Fake);

  return { user, subscription };
};

const endSubscription = async (id: string, endedAt: Date) => {
  await testUtils.createStatusChange(id, BillingStatus.Active, new Date(endedAt.getTime() - 30 * DAY));
  await testUtils.updateSubscription(id, {
    status: BillingStatus.Inactive,
    inactiveReason: BillingInactiveReason.Cancelled,
    endedAt,
  });
};

const withBillingStartedAt = async (startsAt: Date, test: () => Promise<void>) => {
  const originalStartsAt = env.BILLING_STARTS_AT;
  env.BILLING_STARTS_AT = startsAt;

  try {
    await test();
  } finally {
    env.BILLING_STARTS_AT = originalStartsAt;
  }
};

describe('BillingController dashboard (e2e)', () => {
  let app: INestApplication<App>;
  let provider: FakeBillingProvider;

  const get = (path: string) => request(app.getHttpServer()).get(`/api/billing/${path}`).set('Cookie', authCookie);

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
    provider.paymentFailures.clear();
  });

  describe('GET /billing/overview', () => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).get('/api/billing/overview').expect(401);
      await request(app.getHttpServer()).get('/api/billing/payment-failures').expect(401);
    });

    it('is empty without billing data', async () => {
      const { body } = await get('overview').expect(200);

      expect(body).toMatchObject({
        subscriptions: { new: 0, active: 0, pastDue: 0, inactive: 0, paused: 0, cancelling: 0, endedRecently: 0 },
        customers: 0,
        entitledUsers: 0,
        currencies: [],
        outstanding: { total: 0, items: [] },
        paymentFailures: { total: 0, items: [] },
        metering: { unreportedDays: 0, oldestUnreportedDay: null, subscriptions: { total: 0, items: [] } },
        carriedOver: { total: 0, items: [] },
        renewals: { total: 0, items: [] },
        cancellations: { total: 0, items: [] },
        retention: { total: 0, items: [] },
        notices: { counts: [], recent: { total: 0, items: [] } },
      });
    });

    it('gives a complete overview of billing', async () => {
      const alice = await subscribe('alice@example.test');
      await testUtils.updateSubscription(alice.subscription.id, {
        currentPeriodStart: daysFromNow(-10),
        currentPeriodEnd: daysFromNow(3),
      });
      await testUtils.createUsageRecord(alice.subscription.id, { day: utcDay(-1), megabyteMonths: 200_000 });
      await testUtils.createUsageRecord(alice.subscription.id, {
        day: utcDay(-5),
        megabyteMonths: 100_000,
        reportAttempts: 2,
        lastReportError: 'Stripe is unavailable',
      });
      await testUtils.createUsageRecord(alice.subscription.id, {
        day: utcDay(-6),
        megabyteMonths: 100_000,
        reportedAt: daysFromNow(-5),
      });

      const bob = await subscribe('bob@example.test');
      await testUtils.updateSubscription(bob.subscription.id, { paymentFailedAt: daysFromNow(-2) });
      await testUtils.createStatement(bob.subscription.id, 'in_bob', 'open', { total: 4200 });
      await testUtils.createStatement(bob.subscription.id, 'in_bob_paid', 'paid', {
        total: 1000,
        periodStart: daysFromNow(-40),
        periodEnd: daysFromNow(-10),
        paidAt: daysFromNow(-9),
      });

      const carol = await subscribe('carol@example.test');
      const pausedAt = daysFromNow(-3);
      await testUtils.updateSubscription(carol.subscription.id, {
        status: BillingStatus.Inactive,
        inactiveReason: BillingInactiveReason.PaymentFailed,
        paymentFailedAt: daysFromNow(-10),
      });
      await testUtils.createStatusChange(carol.subscription.id, BillingStatus.Inactive, pausedAt);
      await testUtils.createBillingNotice(carol.user.id, BillingNoticeKind.PaymentFailed, daysFromNow(-10));
      await testUtils.createBillingNotice(carol.user.id, BillingNoticeKind.PaymentPaused, pausedAt);

      const dave = await subscribe('dave@example.test');
      await testUtils.updateSubscription(dave.subscription.id, { cancelAt: daysFromNow(5) });

      await testUtils.createUser({ email: 'erin@free.test' });
      await testUtils.createEntitlement({ domain: 'free.test' });
      await testUtils.createEntitlement({ userId: alice.user.id, revokedAt: daysFromNow(-1) });

      const { body } = await get('overview').expect(200);

      expect(body.subscriptions).toEqual({
        new: 0,
        active: 3,
        pastDue: 1,
        inactive: 1,
        paused: 1,
        cancelling: 1,
        endedRecently: 0,
      });
      expect(body.customers).toBe(4);
      expect(body.entitledUsers).toBe(1);
      expect(body.currencies).toEqual([
        { currency: 'usd', currentPeriodEstimate: 200_000, outstanding: 4200, outstandingCount: 1, paidRecently: 1000 },
      ]);
      expect(body.outstanding).toEqual({
        total: 1,
        items: [
          expect.objectContaining({
            providerInvoiceId: 'in_bob',
            userId: bob.user.id,
            email: 'bob@example.test',
            amount: 4200,
            paymentFailedAt: expect.any(String),
          }),
        ],
      });
      expect(body.paymentFailures.items.map((item: { email: string }) => item.email)).toEqual([
        'carol@example.test',
        'bob@example.test',
      ]);
      expect(body.paymentFailures.items[0]).toMatchObject({ pausesAt: null, inactiveSince: pausedAt.toISOString() });
      expect(body.metering).toMatchObject({
        unreportedDays: 2,
        staleDays: 1,
        failingDays: 1,
        oldestUnreportedDay: utcDay(-5).toISOString(),
        subscriptions: {
          total: 1,
          items: [
            expect.objectContaining({
              userId: alice.user.id,
              days: 2,
              reportAttempts: 2,
              lastReportError: 'Stripe is unavailable',
            }),
          ],
        },
      });
      expect(body.renewals.items.map((item: { email: string }) => item.email)).toEqual(['alice@example.test']);
      expect(body.cancellations.items.map((item: { email: string }) => item.email)).toEqual(['dave@example.test']);
      expect(body.retention).toEqual({
        total: 1,
        items: [
          expect.objectContaining({
            userId: carol.user.id,
            stoppedAt: pausedAt.toISOString(),
            keptUntil: new Date(pausedAt.getTime() + 30 * DAY).toISOString(),
            deletedBy: new Date(pausedAt.getTime() + 90 * DAY).toISOString(),
            lastNotice: { kind: BillingNoticeKind.PaymentPaused, createdAt: pausedAt.toISOString() },
          }),
        ],
      });
      expect(body.notices.counts).toEqual(
        expect.arrayContaining([
          { kind: BillingNoticeKind.PaymentFailed, count: 1 },
          { kind: BillingNoticeKind.PaymentPaused, count: 1 },
        ]),
      );
      expect(body.notices.recent.items[0]).toMatchObject({
        userId: carol.user.id,
        kind: BillingNoticeKind.PaymentPaused,
      });
    });

    it('estimates only the usage inside the current period, even after its end has passed', async () => {
      const { subscription } = await subscribe('henry@example.test');
      await testUtils.updateSubscription(subscription.id, {
        currentPeriodStart: utcDay(-20),
        currentPeriodEnd: utcDay(-5),
      });
      await testUtils.createUsageRecord(subscription.id, { day: utcDay(-21), megabyteMonths: 700_000 });
      await testUtils.createUsageRecord(subscription.id, { day: utcDay(-10), megabyteMonths: 100_000 });
      await testUtils.createUsageRecord(subscription.id, { day: utcDay(-6), megabyteMonths: 100_000 });
      await testUtils.createUsageRecord(subscription.id, { day: utcDay(-5), megabyteMonths: 300_000 });
      await testUtils.createUsageRecord(subscription.id, { day: utcDay(-2), megabyteMonths: 300_000 });

      const { body } = await get('overview').expect(200);

      expect(body.currencies).toEqual([
        { currency: 'usd', currentPeriodEstimate: 100_000, outstanding: 0, outstandingCount: 0, paidRecently: 0 },
      ]);
    });

    it('counts statements by when they were paid, not when their period ended', async () => {
      const { subscription } = await subscribe('iris@example.test');
      await testUtils.createStatement(subscription.id, 'in_old_paid_recently', 'paid', {
        total: 700,
        periodStart: daysFromNow(-130),
        periodEnd: daysFromNow(-100),
        paidAt: daysFromNow(-2),
      });
      await testUtils.createStatement(subscription.id, 'in_recent_paid_long_ago', 'paid', {
        total: 50,
        periodStart: daysFromNow(-35),
        periodEnd: daysFromNow(-5),
        paidAt: daysFromNow(-45),
      });
      await testUtils.createStatement(subscription.id, 'in_unknown_payment', 'paid', {
        total: 9,
        periodStart: daysFromNow(-30),
        periodEnd: daysFromNow(-1),
      });

      const { body } = await get('overview').expect(200);

      expect(body.currencies).toEqual([
        { currency: 'usd', currentPeriodEstimate: 0, outstanding: 0, outstandingCount: 0, paidRecently: 700 },
      ]);
    });

    it('keeps accounts still covered by free storage out of retention after their subscription ends', async () => {
      const originalStartsAt = env.BILLING_STARTS_AT;
      env.BILLING_STARTS_AT = daysFromNow(-60);

      try {
        const endedAt = daysFromNow(-10);
        const permanent = await subscribe('permanent@example.test');
        const domain = await subscribe('someone@covered.test');
        const lapsed = await subscribe('lapsed@example.test');
        const uncovered = await subscribe('uncovered@example.test');

        for (const { subscription } of [permanent, domain, lapsed, uncovered]) {
          await endSubscription(subscription.id, endedAt);
        }

        await testUtils.createEntitlement({ userId: permanent.user.id });
        await testUtils.createEntitlement({ domain: 'covered.test' });
        await testUtils.createEntitlement({ userId: lapsed.user.id, endsAt: daysFromNow(-1) });

        const { body } = await get('overview').expect(200);

        expect(body.retention.total).toBe(2);
        expect(body.retention.items.map((item: { userId: string }) => item.userId).toSorted()).toEqual(
          [lapsed.user.id, uncovered.user.id].toSorted(),
        );
      } finally {
        env.BILLING_STARTS_AT = originalStartsAt;
      }
    });

    it('counts free storage through the current payer, covering family members of an entitled owner', async () => {
      const owner = await testUtils.createUser({ email: 'owner@example.test' });
      const member = await testUtils.createUser({ email: 'member@example.test' });
      await testUtils.joinFamily(member.id, owner.id);
      await testUtils.createEntitlement({ userId: owner.id });

      const unentitledOwner = await testUtils.createUser({ email: 'unentitled@example.test' });
      const grantedMember = await testUtils.createUser({ email: 'granted@example.test' });
      const domainMember = await testUtils.createUser({ email: 'someone@covered.test' });
      await testUtils.joinFamily(grantedMember.id, unentitledOwner.id);
      await testUtils.joinFamily(domainMember.id, unentitledOwner.id);
      await testUtils.createEntitlement({ userId: grantedMember.id });
      await testUtils.createEntitlement({ domain: 'covered.test' });

      await testUtils.createUser({ email: 'solo@covered.test' });

      const { body } = await get('overview').expect(200);

      expect(body.entitledUsers).toBe(3);
    });

    it('lists only renewals within the coming week, not periods that have already ended', async () => {
      const upcoming = await subscribe('upcoming@example.test');
      const overdue = await subscribe('overdue@example.test');
      await testUtils.updateSubscription(upcoming.subscription.id, {
        currentPeriodStart: daysFromNow(-25),
        currentPeriodEnd: daysFromNow(5),
      });
      await testUtils.updateSubscription(overdue.subscription.id, {
        currentPeriodStart: daysFromNow(-60),
        currentPeriodEnd: daysFromNow(-30),
      });

      const { body } = await get('overview').expect(200);

      expect(body.renewals).toEqual({ total: 1, items: [expect.objectContaining({ userId: upcoming.user.id })] });
    });

    it('keeps checkouts that expired without ever becoming active out of retention', async () => {
      await withBillingStartedAt(daysFromNow(-60), async () => {
        const endedAt = daysFromNow(-10);
        const abandoned = await subscribe('abandoned@example.test');
        const stopped = await subscribe('stopped@example.test');
        await testUtils.updateSubscription(abandoned.subscription.id, {
          status: BillingStatus.Inactive,
          inactiveReason: BillingInactiveReason.Cancelled,
          endedAt,
        });
        await endSubscription(stopped.subscription.id, endedAt);

        const { body } = await get('overview').expect(200);

        expect(body.retention).toEqual({ total: 1, items: [expect.objectContaining({ userId: stopped.user.id })] });
      });
    });

    it('keeps users whose family payer still provides backups out of retention after their own subscription ends', async () => {
      await withBillingStartedAt(daysFromNow(-60), async () => {
        const endedAt = daysFromNow(-10);
        const paying = await subscribe('paying-owner@example.test');
        const entitledOwner = await testUtils.createUser({ email: 'entitled-owner@example.test' });
        await testUtils.createEntitlement({ userId: entitledOwner.id });
        const lapsedOwner = await testUtils.createUser({ email: 'lapsed-owner@example.test' });

        const inPayingFamily = await subscribe('in-paying@example.test');
        const inEntitledFamily = await subscribe('in-entitled@example.test');
        const inLapsedFamily = await subscribe('in-lapsed@example.test');
        await testUtils.joinFamily(inPayingFamily.user.id, paying.user.id);
        await testUtils.joinFamily(inEntitledFamily.user.id, entitledOwner.id);
        await testUtils.joinFamily(inLapsedFamily.user.id, lapsedOwner.id);
        await testUtils.createEntitlement({ userId: inLapsedFamily.user.id });

        for (const { subscription } of [inPayingFamily, inEntitledFamily, inLapsedFamily]) {
          await endSubscription(subscription.id, endedAt);
        }

        const { body } = await get('overview').expect(200);

        expect(body.retention).toEqual({
          total: 1,
          items: [expect.objectContaining({ userId: inLapsedFamily.user.id })],
        });
      });
    });

    it('finds a carried balance beyond the first batch of candidates', async () => {
      const settledStart = utcDay(-35);
      const settledEnd = utcDay(-5);

      for (let index = 0; index < 105; index++) {
        const { subscription } = await subscribe(`settled-${index}@example.test`);
        await testUtils.updateSubscription(subscription.id, {
          currentPeriodStart: settledEnd,
          currentPeriodEnd: utcDay(10),
        });
        await testUtils.createStatement(subscription.id, `in_settled_${index}`, 'paid', {
          total: 0,
          periodStart: settledStart,
          periodEnd: settledEnd,
        });
      }

      const { user, subscription } = await subscribe('carrying@example.test');
      await testUtils.updateSubscription(subscription.id, {
        startedAt: settledStart,
        currentPeriodStart: settledEnd,
        currentPeriodEnd: utcDay(25),
      });
      await testUtils.createStatement(subscription.id, 'in_carrying', 'paid', {
        total: 0,
        periodStart: settledStart,
        periodEnd: settledEnd,
      });
      await testUtils.createUsageRecord(subscription.id, { day: utcDay(-20), megabyteMonths: 10 });

      const { body } = await get('overview').expect(200);

      expect(body.carriedOver).toEqual({
        total: 1,
        items: [expect.objectContaining({ userId: user.id, periods: 1 })],
      });
    });

    it('lists balances carried below the minimum charge', async () => {
      const { user, subscription } = await subscribe('frank@example.test');
      const periodStart = utcDay(-35);
      const periodEnd = utcDay(-5);
      await testUtils.updateSubscription(subscription.id, {
        startedAt: periodStart,
        currentPeriodStart: periodEnd,
        currentPeriodEnd: utcDay(25),
      });
      await testUtils.createStatement(subscription.id, 'in_frank', 'paid', { total: 0, periodStart, periodEnd });
      await testUtils.createUsageRecord(subscription.id, {
        day: utcDay(-20),
        megabyteMonths: 10,
        reportedAt: utcDay(-19),
      });

      const { body } = await get('overview').expect(200);

      expect(body.carriedOver).toEqual({
        total: 1,
        items: [expect.objectContaining({ userId: user.id, periods: 1, currency: 'usd' })],
      });
      expect(body.carriedOver.items[0].amount).toBeGreaterThan(0);
    });
  });

  describe('GET /billing/payment-failures', () => {
    it("returns the provider's decline details for failing subscriptions", async () => {
      const { subscription } = await subscribe('grace@example.test');
      await testUtils.updateSubscription(subscription.id, { paymentFailedAt: daysFromNow(-1) });
      await subscribe('healthy@example.test');
      provider.paymentFailures.set(subscription.providerSubscriptionId, {
        amountDue: 4200,
        currency: 'usd',
        paymentUrl: 'https://invoice.example/1',
        card: { brand: 'visa', last4: '4242' },
        reason: 'Your card was declined.',
        needsAuthentication: false,
      });

      const { body } = await get('payment-failures').expect(200);

      expect(body).toEqual({
        enabled: true,
        unavailable: 0,
        items: [
          {
            subscriptionId: subscription.id,
            amountDue: 4200,
            currency: 'usd',
            paymentUrl: 'https://invoice.example/1',
            card: { brand: 'visa', last4: '4242' },
            reason: 'Your card was declined.',
            needsAuthentication: false,
          },
        ],
      });
    });
  });
});
