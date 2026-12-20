import { MS_PER_DAY } from '@common/server';
import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Insertable, Kysely } from 'kysely';
import { env } from 'src/env.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import {
  BillingInactiveReason,
  BillingNoticeKind,
  BillingProviderName,
  BillingRoute,
  BillingStatus,
} from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingStatementTable } from 'src/schema/tables/billingStatement.table.js';
import { BillingSubscriptionTable } from 'src/schema/tables/billingSubscription.table.js';
import { BillingUsageRecordTable } from 'src/schema/tables/billingUsageRecord.table.js';
import { BillingService } from 'src/services/billing.service.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { BillingMetricsService } from 'src/services/worker/billingMetrics.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { imports, providers } from '../src/modules/worker.module.js';
import { FakeBillingProvider } from './fakeBillingProvider.js';
import { testUtils } from './testUtils.js';

const TB = 1_000_000_000_000;

const daysFromNow = (days: number) => new Date(Date.now() + days * MS_PER_DAY);

const payer = async (name: string, billableBytes: number) => {
  const { user, connection } = await testUtils.createUser(name, `${name}@example.com`, name);
  if (billableBytes > 0) {
    await testUtils.setConnectionBillableBytes(connection.id, billableBytes);
  }
  return user.id;
};

describe('Billing metrics (e2e)', () => {
  let app: INestApplication;
  let db: Kysely<DB>;
  const provider = new FakeBillingProvider();
  const gauges = new Map<string, { record: jest.Mock }>();
  const metricService = {
    getCounter: jest.fn(() => ({ add: jest.fn() })),
    getGauge: jest.fn((name: string) => {
      const gauge = { record: jest.fn() };
      gauges.set(name, gauge);
      return gauge;
    }),
  };

  const recorded = (name: string) =>
    gauges.get(name)!.record.mock.calls.map(([value, attributes]) => ({ value, attributes }));

  const subscribe = async (userId: string, subscription: Partial<Insertable<BillingSubscriptionTable>> = {}) => {
    const customer = await db
      .insertInto('billingCustomers')
      .values({ userId, provider: BillingProviderName.Fake, providerCustomerId: `cus_${userId}` })
      .returning('id')
      .executeTakeFirstOrThrow();
    const { id } = await db
      .insertInto('billingSubscriptions')
      .values({
        billingCustomerId: customer.id,
        provider: BillingProviderName.Fake,
        providerSubscriptionId: `sub_${userId}`,
        providerPriceId: 'price_1',
        route: BillingRoute.ProviderMerchant,
        status: BillingStatus.Active,
        currency: 'usd',
        startedAt: new Date('2026-01-01T00:00:00Z'),
        currentPeriodStart: new Date('2026-12-01T00:00:00Z'),
        currentPeriodEnd: new Date('2027-01-01T00:00:00Z'),
        syncedAt: new Date(),
        ...subscription,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    return id;
  };

  const usageRecord = (
    billingSubscriptionId: string,
    day: Date,
    record: Partial<Insertable<BillingUsageRecordTable>>,
  ) =>
    db
      .insertInto('billingUsageRecords')
      .values({
        billingSubscriptionId,
        day: new Date(`${day.toISOString().slice(0, 10)}T00:00:00.000Z`),
        userIds: [],
        billableBytes: 0,
        megabyteMonths: 0,
        unitAmountDecimal: '0.0006',
        currency: 'usd',
        ...record,
      })
      .execute();

  const statement = (
    billingSubscriptionId: string,
    providerInvoiceId: string,
    values: Partial<Insertable<BillingStatementTable>>,
  ) =>
    db
      .insertInto('billingStatements')
      .values({
        billingSubscriptionId,
        provider: BillingProviderName.Fake,
        providerInvoiceId,
        status: 'paid',
        periodStart: daysFromNow(-40),
        periodEnd: daysFromNow(-10),
        megabyteMonths: 0,
        subtotal: 0,
        tax: 0,
        total: 0,
        currency: 'usd',
        syncedAt: new Date(),
        ...values,
      })
      .execute();

  beforeAll(async () => {
    db = new Kysely(getKyselyConfig());
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(metricService)
      .overrideProvider(BillingProviderRepository)
      .useValue(provider)
      .overrideProvider(MetricsService)
      .useValue({})
      .overrideProvider(BetaInvitesService)
      .useValue({})
      .overrideProvider(InviteMetricsService)
      .useValue({})
      .overrideProvider(EmailRepository)
      .useValue({ isEnabled: () => false })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  beforeEach(async () => {
    for (const gauge of gauges.values()) {
      gauge.record.mockClear();
    }
    await testUtils.resetDatabase();
    Object.assign(provider, new FakeBillingProvider());
    provider.currentPrice = { perTerabyteMonth: '600', currency: 'usd' };
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 0;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = null;
  });

  it('attributes the capped family total once, keeps closed offers and resets revoked and renamed series', async () => {
    const owner = await payer('supporter', TB);
    const member = await payer('member', 2 * TB);
    await testUtils.joinFamily(member, owner);
    const offer = await db
      .insertInto('storageOffers')
      .values({
        name: 'Contributors',
        requiresSubscription: false,
        keepMinimum: false,
        roleIds: ['123'],
        discordUserIds: [],
        freeGigabytes: 2000,
        createdBy: 'staff',
        closedAt: new Date(),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    for (const userId of [owner, member]) {
      const grant = await db
        .insertInto('billingEntitlements')
        .values({
          userId,
          createdAt: daysFromNow(-3),
          reason: 'private',
          createdBy: 'staff',
          freeGigabytes: userId === owner ? 1500 : 2000,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('storageOfferClaims')
        .values({
          offerId: offer.id,
          claimedAt: new Date(),
          userId,
          discordUserId: userId,
          entitlementId: grant.id,
        })
        .execute();
    }
    await db
      .insertInto('billingEntitlements')
      .values([
        { userId: owner, createdAt: daysFromNow(-3), reason: 'smaller', createdBy: 'staff', freeGigabytes: 500 },
        { userId: owner, createdAt: daysFromNow(-3), reason: 'expired', createdBy: 'staff', endsAt: daysFromNow(-1) },
        {
          userId: owner,
          createdAt: daysFromNow(-3),
          reason: 'inactive',
          createdBy: 'staff',
          requiresSubscription: true,
        },
      ])
      .execute();
    const service = app.get(BillingMetricsService);
    await service.sync();
    const attributes = { source: 'offer', offer_id: offer.id };
    for (const [metric, value] of Object.entries({
      claims: 2,
      payers: 1,
      granted_bytes: 1.5 * TB,
      covered_bytes: 1.5 * TB,
      stored_bytes: 3 * TB,
    })) {
      expect(recorded('billing_free_storage_' + metric)).toContainEqual({ attributes, value });
    }
    await db.updateTable('storageOffers').set({ name: 'New name' }).where('id', '=', offer.id).execute();
    await db
      .updateTable('billingEntitlements')
      .set({ revokedAt: new Date() })
      .where('reason', '=', 'private')
      .execute();
    for (const gauge of gauges.values()) {
      gauge.record.mockClear();
    }
    await service.sync();
    expect(recorded('billing_free_storage_covered_bytes')).toEqual(
      expect.arrayContaining([
        { attributes, value: 0 },
        { attributes: { source: 'direct', offer_id: 'direct' }, value: TB / 2 },
      ]),
    );
    expect(recorded('billing_free_storage_info')).toEqual(
      expect.arrayContaining([
        { attributes: { ...attributes, offer: 'Contributors' }, value: 0 },
        { attributes: { ...attributes, offer: 'New name' }, value: 1 },
      ]),
    );
  });

  it('counts a base-price bonus only above included storage and gives precedence to a full waiver', async () => {
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
    const userId = await payer('subscriber', 0.7 * TB);
    await subscribe(userId);
    await db
      .insertInto('billingEntitlements')
      .values({
        userId,
        freeGigabytes: 500,
        requiresSubscription: true,
        keepMinimum: true,
        createdAt: daysFromNow(-3),
        reason: 'test',
        createdBy: 'staff',
      })
      .execute();
    const service = app.get(BillingMetricsService);
    await service.sync();
    expect(recorded('billing_free_storage_covered_bytes')).toContainEqual({
      attributes: { source: 'direct', offer_id: 'direct' },
      value: TB / 5,
    });
    await db
      .insertInto('billingEntitlements')
      .values({ domain: 'example.com', createdAt: daysFromNow(-3), reason: 'test', createdBy: 'staff' })
      .execute();
    await service.sync();
    expect(recorded('billing_free_storage_covered_bytes')).toContainEqual({
      attributes: { source: 'domain', offer_id: 'domain' },
      value: 0.7 * TB,
    });
  });

  it('attributes the whole family to a smaller waiver covering their exact usage ahead of a larger bonus', async () => {
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
    const userId = await payer('bonus', 0.7 * TB);
    await subscribe(userId);
    const terms = {
      freeGigabytes: 1000,
      requiresSubscription: true,
      keepMinimum: true,
      createdAt: daysFromNow(-3),
      createdBy: 'staff',
    };
    const { id: offerId } = await db
      .insertInto('storageOffers')
      .values({ ...terms, name: 'Bonus', roleIds: ['123'], discordUserIds: [] })
      .returning('id')
      .executeTakeFirstOrThrow();
    const { id: entitlementId } = await db
      .insertInto('billingEntitlements')
      .values({ ...terms, userId, reason: 'bonus' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('storageOfferClaims')
      .values({ offerId, userId, entitlementId, discordUserId: '123', claimedAt: terms.createdAt })
      .execute();
    await db
      .insertInto('billingEntitlements')
      .values({ userId, freeGigabytes: 700, createdAt: daysFromNow(-2), createdBy: 'staff', reason: 'waiver' })
      .execute();
    await app.get(BillingMetricsService).sync();
    for (const [metric, value] of Object.entries({ covered_bytes: 0.7 * TB, payers: 1, stored_bytes: 0.7 * TB })) {
      expect(recorded('billing_free_storage_' + metric)).toEqual(
        expect.arrayContaining([
          { attributes: { source: 'direct', offer_id: 'direct' }, value },
          { attributes: { source: 'offer', offer_id: offerId }, value: 0 },
        ]),
      );
    }
  });

  it('counts open subscriptions by status, leaving out ended ones', async () => {
    await subscribe(await payer('active', 0));
    await subscribe(await payer('failing', 0), { status: BillingStatus.Inactive });
    await subscribe(await payer('ended', 0), { endedAt: new Date('2026-11-01T00:00:00Z') });

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_subscriptions')).toEqual(
      expect.arrayContaining([
        { value: 1, attributes: { status: 'active' } },
        { value: 1, attributes: { status: 'inactive' } },
        { value: 0, attributes: { status: 'new' } },
      ]),
    );
  });

  it('adds up subscriptions of the same status across billing providers', async () => {
    await subscribe(await payer('fake', 0));
    await subscribe(await payer('stripe', 0), { provider: BillingProviderName.Stripe });

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_subscriptions')).toEqual(
      expect.arrayContaining([{ value: 2, attributes: { status: 'active' } }]),
    );
    expect(recorded('billing_subscriptions')).toHaveLength(3);
  });

  it("prices each active payer's family storage, leaving out entitled, inactive and ended payers", async () => {
    const owner = await payer('owner', 2 * TB);
    const member = await payer('member', 1 * TB);
    await testUtils.joinFamily(member, owner);
    await subscribe(owner);

    const entitled = await payer('entitled', 5 * TB);
    await subscribe(entitled);
    await db
      .insertInto('billingEntitlements')
      .values({ userId: entitled, reason: 'test', createdBy: 'test-admin' })
      .execute();

    await subscribe(await payer('failing', 7 * TB), { status: BillingStatus.Inactive });
    await subscribe(await payer('ended', 11 * TB), { endedAt: new Date('2026-11-01T00:00:00Z') });

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_expected_monthly_revenue')).toEqual([{ value: 18, attributes: { currency: 'usd' } }]);
    expect(recorded('billing_paying_storage_bytes')).toEqual([{ value: 3 * TB, attributes: { currency: 'usd' } }]);
  });

  it('counts actual storage for paying customers, including usage covered by the base price', async () => {
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
    provider.prices.set('price_1', '0.00065');

    await subscribe(await payer('small', TB / 4));
    await db
      .updateTable('connectionMetrics')
      .set({ sizeBytes: TB / 5 })
      .execute();
    await subscribe(await payer('large', TB));
    await subscribe(await payer('empty', 0));

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_expected_monthly_revenue')).toEqual([{ value: 12.25, attributes: { currency: 'usd' } }]);
    expect(recorded('billing_paying_storage_bytes')).toEqual([{ value: 1.2 * TB, attributes: { currency: 'usd' } }]);
  });

  it('excludes data with a zero charge even when there is no grant', async () => {
    await subscribe(await payer('rounds-down', 1_000_000));

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_expected_monthly_revenue')).toEqual([{ value: 0, attributes: { currency: 'usd' } }]);
    expect(recorded('billing_paying_storage_bytes')).toEqual([{ value: 0, attributes: { currency: 'usd' } }]);
  });

  it('splits open subscriptions into states and counts recent endings and the coming week', async () => {
    const period = { currentPeriodStart: daysFromNow(-25), currentPeriodEnd: daysFromNow(5) };
    await subscribe(await payer('renewing', 0), period);
    await subscribe(await payer('later', 0), { ...period, currentPeriodEnd: daysFromNow(20) });
    await subscribe(await payer('past-due', 0), { ...period, paymentFailedAt: daysFromNow(-2) });
    await subscribe(await payer('leaving', 0), { ...period, cancelAt: daysFromNow(5) });
    await subscribe(await payer('paused', 0), {
      status: BillingStatus.Inactive,
      inactiveReason: BillingInactiveReason.PaymentFailed,
      paymentFailedAt: daysFromNow(-20),
    });
    await subscribe(await payer('incomplete', 0), { status: BillingStatus.New });
    await subscribe(await payer('cancelled', 0), {
      status: BillingStatus.Inactive,
      inactiveReason: BillingInactiveReason.Cancelled,
      endedAt: daysFromNow(-3),
    });
    await subscribe(await payer('long-gone', 0), { endedAt: daysFromNow(-45) });

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_subscription_states')).toEqual(
      expect.arrayContaining([
        { value: 2, attributes: { state: 'active' } },
        { value: 1, attributes: { state: 'past_due' } },
        { value: 1, attributes: { state: 'cancel_scheduled' } },
        { value: 1, attributes: { state: 'paused' } },
        { value: 1, attributes: { state: 'incomplete' } },
        { value: 0, attributes: { state: 'inactive' } },
      ]),
    );
    expect(recorded('billing_subscriptions_ended_30d')).toEqual(
      expect.arrayContaining([
        { value: 1, attributes: { reason: 'cancelled' } },
        { value: 0, attributes: { reason: 'payment_failed' } },
        { value: 0, attributes: { reason: 'none' } },
      ]),
    );
    expect(recorded('billing_renewals_next_7d')).toEqual([{ value: 2, attributes: undefined }]);
    expect(recorded('billing_cancellations_next_7d')).toEqual([{ value: 1, attributes: undefined }]);
    expect(recorded('billing_customers')).toEqual([{ value: 8, attributes: undefined }]);
  });

  it('counts users with an allowance in force through their payer, including family members', async () => {
    const own = await payer('own', 0);
    await testUtils.createUser('domain', 'domain@covered.example', 'domain');
    const revoked = await payer('revoked', 0);
    const expired = await payer('expired', 0);
    await payer('uncovered', 0);
    const subscriber = await payer('subscriber', 0);
    const pending = await payer('pending', 0);
    await subscribe(subscriber);
    await testUtils.joinFamily(await payer('member', 0), subscriber);
    const audit = { reason: 'test', createdBy: 'test-admin', createdAt: daysFromNow(-2) };
    await db
      .insertInto('billingEntitlements')
      .values([
        { userId: own, ...audit },
        { userId: subscriber, requiresSubscription: true, ...audit },
        { userId: pending, requiresSubscription: true, ...audit },
        { domain: 'covered.example', ...audit },
        { userId: revoked, ...audit, revokedAt: daysFromNow(-1) },
        { userId: expired, ...audit, endsAt: daysFromNow(-1) },
      ])
      .execute();

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_entitled_users')).toEqual([{ value: 4, attributes: undefined }]);
  });

  it('sums outstanding statements, those paid in the last 30 days and the rest whose period ended then', async () => {
    const id = await subscribe(await payer('payer', 0));
    await statement(id, 'in_open', { status: 'open', total: 1250 });
    await statement(id, 'in_lost', { status: 'uncollectible', total: 800, periodEnd: daysFromNow(-60) });
    await statement(id, 'in_paid', { status: 'paid', total: 4200, paidAt: daysFromNow(-9) });
    await statement(id, 'in_old', {
      status: 'paid',
      total: 9900,
      periodEnd: daysFromNow(-45),
      paidAt: daysFromNow(-44),
    });
    await statement(id, 'in_late', {
      status: 'paid',
      total: 300,
      periodEnd: daysFromNow(-60),
      paidAt: daysFromNow(-2),
    });
    await statement(id, 'in_early', {
      status: 'paid',
      total: 700,
      periodEnd: daysFromNow(-5),
      paidAt: daysFromNow(-35),
    });
    await statement(id, 'in_unknown', { status: 'paid', total: 5000, paidAt: null });

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_statements_outstanding')).toEqual(
      expect.arrayContaining([
        { value: 1, attributes: { currency: 'usd', status: 'open' } },
        { value: 1, attributes: { currency: 'usd', status: 'uncollectible' } },
      ]),
    );
    expect(recorded('billing_statements_outstanding_amount')).toEqual(
      expect.arrayContaining([
        { value: 12.5, attributes: { currency: 'usd', status: 'open' } },
        { value: 8, attributes: { currency: 'usd', status: 'uncollectible' } },
      ]),
    );
    expect(recorded('billing_statements_amount_30d')).toEqual(
      expect.arrayContaining([
        { value: 45, attributes: { currency: 'usd', status: 'paid' } },
        { value: 12.5, attributes: { currency: 'usd', status: 'open' } },
      ]),
    );
    expect(recorded('billing_statements_amount_30d')).toHaveLength(2);
  });

  it('reports how far usage reporting lags and how much of it fails', async () => {
    const id = await subscribe(await payer('payer', 0));
    await usageRecord(id, daysFromNow(-3), { reportedAt: daysFromNow(-2) });
    await usageRecord(id, daysFromNow(-2), { createdAt: daysFromNow(-1), lastReportError: 'boom', reportAttempts: 2 });
    await usageRecord(id, daysFromNow(-1), {});

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_usage_unreported_days')).toEqual([{ value: 2, attributes: undefined }]);
    expect(recorded('billing_usage_report_failures')).toEqual([{ value: 1, attributes: undefined }]);
    const [{ value: age }] = recorded('billing_usage_unreported_oldest_age_seconds');
    expect(age).toBeGreaterThanOrEqual(86_400);
    expect(age).toBeLessThan(86_400 + 300);
  });

  it('counts recorded notices by kind over a day and a month', async () => {
    const user = await payer('payer', 0);
    await db
      .insertInto('billingNotices')
      .values([
        { userId: user, kind: BillingNoticeKind.PaymentFailed, reference: 'a', createdAt: daysFromNow(-0.5) },
        { userId: user, kind: BillingNoticeKind.PaymentFailed, reference: 'b', createdAt: daysFromNow(-10) },
        { userId: user, kind: BillingNoticeKind.Enabled, reference: 'c', createdAt: daysFromNow(-40) },
      ])
      .execute();

    await app.get(BillingMetricsService).sync();

    expect(recorded('billing_notices_recorded_24h')).toEqual(
      expect.arrayContaining([{ value: 1, attributes: { kind: 'payment_failed' } }]),
    );
    expect(recorded('billing_notices_recorded_30d')).toEqual(
      expect.arrayContaining([
        { value: 2, attributes: { kind: 'payment_failed' } },
        { value: 0, attributes: { kind: 'enabled' } },
      ]),
    );
  });

  it('estimates the open periods with the usage they carry over, as the billing page does', async () => {
    const periodStart = daysFromNow(-10);
    const id = await subscribe(await payer('payer', 0), {
      currentPeriodStart: periodStart,
      currentPeriodEnd: daysFromNow(20),
    });
    await statement(id, 'in_carried', { periodStart: daysFromNow(-40), periodEnd: periodStart, total: 0 });
    await usageRecord(id, daysFromNow(-20), { megabyteMonths: 500_000, reportedAt: daysFromNow(-19) });
    await usageRecord(id, daysFromNow(-5), { megabyteMonths: 1_000_000 });
    await subscribe(await payer('ended', 0), { endedAt: daysFromNow(-1) });

    await app.get(BillingMetricsService).syncOpenPeriods();

    const subscription = await db
      .selectFrom('billingSubscriptions')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    const estimate = await app
      .get(BillingService)
      .estimate(id, subscription.currentPeriodStart, subscription.currentPeriodEnd);
    expect(estimate.amount).toBe(900);
    expect(recorded('billing_current_period_estimate')).toEqual([{ value: 9, attributes: { currency: 'usd' } }]);
    expect(recorded('billing_carried_over_amount')).toEqual([{ value: 3, attributes: { currency: 'usd' } }]);
    expect(recorded('billing_carried_over_subscriptions')).toEqual([{ value: 1, attributes: { currency: 'usd' } }]);
  });
});
