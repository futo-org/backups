import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Insertable, Kysely } from 'kysely';
import { env } from 'src/env.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingSubscriptionTable } from 'src/schema/tables/billingSubscription.table.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { BillingMetricsService } from 'src/services/worker/billingMetrics.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { imports, providers } from '../src/modules/worker.module.js';
import { FakeBillingProvider } from './fakeBillingProvider.js';
import { testUtils } from './testUtils.js';

const TB = 1_000_000_000_000;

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
    await db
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
      .execute();
  };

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
  });
});
