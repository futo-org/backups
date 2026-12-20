import { jest } from '@jest/globals';
import { env } from 'src/env.js';
import {
  BillingInactiveReason,
  BillingNoticeKind,
  BillingProviderName,
  BillingRoute,
  BillingStatus,
} from 'src/schema/enum.js';
import { BillingDashboardService } from './billingDashboard.service.js';

const now = new Date('2026-12-19T12:00:00Z');
const day = 86_400_000;

const subscriptionRow = (overrides: Record<string, unknown> = {}) => ({
  subscriptionId: '00000000-0000-0000-0000-00000000000s',
  provider: BillingProviderName.Stripe,
  providerSubscriptionId: 'sub_1',
  status: BillingStatus.Active,
  inactiveReason: null,
  route: BillingRoute.ProviderMerchant,
  currency: 'usd',
  currentPeriodStart: new Date('2026-12-01T00:00:00Z'),
  currentPeriodEnd: new Date('2027-01-01T00:00:00Z'),
  cancelAt: null,
  endedAt: null,
  paymentFailedAt: null,
  userId: '00000000-0000-0000-0000-00000000000u',
  email: 'payer@example.com',
  inactiveSince: null,
  ...overrides,
});

const empty = { total: 0, items: [] };

describe(BillingDashboardService.name, () => {
  let dashboard: { [k: string]: jest.Mock<(...args: never[]) => Promise<unknown>> };
  let billing: {
    hasCreditAccess: jest.Mock<(id: string) => Promise<boolean>>;
    getCurrentEntitlements: jest.Mock<() => Promise<Map<string, unknown>>>;
    getCarriedOver: jest.Mock<(...args: never[]) => Promise<unknown>>;
  };
  let provider: {
    name: BillingProviderName;
    isEnabled: jest.Mock<() => boolean>;
    getPaymentFailure: jest.Mock<(id: string) => Promise<unknown>>;
  };
  let sut: BillingDashboardService;
  const original = { ...env };

  beforeEach(() => {
    const resolve = (value: unknown) => jest.fn<(...args: never[]) => Promise<unknown>>().mockResolvedValue(value);
    dashboard = {
      getSubscriptionCounts: resolve({
        new: 1,
        active: 4,
        pastDue: 1,
        inactive: 2,
        paused: 1,
        cancelling: 1,
        endedRecently: 3,
      }),
      countCustomers: resolve(9),
      countEntitledUsers: resolve(2),
      getCurrentPeriodUsage: resolve([]),
      getStatementTotals: resolve([]),
      getOutstandingStatements: resolve(empty),
      getPaymentFailures: resolve(empty),
      getUnreportedUsageSummary: resolve({ records: 0, stale: 0, failing: 0, oldestDay: null }),
      getUnreportedUsage: resolve(empty),
      getCarryCandidates: resolve([]),
      getRenewals: resolve(empty),
      getCancellations: resolve(empty),
      getStoppedSubscriptions: resolve([]),
      getFamilyPayers: resolve(new Map()),
      getCreditHolderIds: resolve([]),
      getLatestSubscriptions: resolve(new Map()),
      getLatestNotices: resolve(new Map()),
      getNoticeCounts: resolve([]),
      getRecentNotices: resolve(empty),
    };
    billing = {
      hasCreditAccess: jest.fn<(id: string) => Promise<boolean>>().mockResolvedValue(false),
      getCurrentEntitlements: jest.fn<() => Promise<Map<string, unknown>>>().mockResolvedValue(new Map()),
      getCarriedOver: jest.fn<(...args: never[]) => Promise<unknown>>(),
    };
    provider = {
      name: BillingProviderName.Stripe,
      isEnabled: jest.fn<() => boolean>().mockReturnValue(true),
      getPaymentFailure: jest.fn<(id: string) => Promise<unknown>>(),
    };
    sut = new BillingDashboardService(dashboard as never, billing as never, provider as never);
    Object.assign(env, { BILLING_MINIMUM_MEGABYTE_MONTHS: 100, BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE: null });
  });

  afterEach(() => {
    Object.assign(env, original);
  });

  describe('getOverview', () => {
    it('reports counts and passes the recent and stale windows to the repository', async () => {
      const overview = await sut.getOverview(now);

      expect(overview).toMatchObject({
        generatedAt: now,
        recentDays: 30,
        customers: 9,
        entitledUsers: 2,
        subscriptions: { active: 4, pastDue: 1, paused: 1 },
        currencies: [],
      });
      expect(dashboard.getSubscriptionCounts).toHaveBeenCalledWith(new Date(now.getTime() - 30 * day));
      expect(dashboard.getUnreportedUsage).toHaveBeenCalledWith(new Date(now.getTime() - 2 * day), 50);
      expect(dashboard.getRenewals).toHaveBeenCalledWith(now, new Date(now.getTime() + 7 * day), 50);
    });

    it('estimates the current period with the minimum, waiving it for fully free periods', async () => {
      dashboard.getCurrentPeriodUsage.mockResolvedValue([
        {
          subscriptionId: 'a',
          currency: 'usd',
          unitAmountDecimal: '0.5',
          megabyteMonths: 10,
          days: 3,
          entitledDays: 0,
        },
        {
          subscriptionId: 'b',
          currency: 'usd',
          unitAmountDecimal: '0.5',
          megabyteMonths: 400,
          days: 3,
          entitledDays: 1,
        },
        { subscriptionId: 'c', currency: 'eur', unitAmountDecimal: '0.5', megabyteMonths: 0, days: 2, entitledDays: 2 },
      ]);
      dashboard.getStatementTotals.mockResolvedValue([
        { currency: 'eur', outstanding: 900, outstandingCount: 1, paid: 0 },
        { currency: 'gbp', outstanding: 0, outstandingCount: 0, paid: 0 },
      ]);

      const { currencies } = await sut.getOverview(now);

      expect(currencies).toEqual([
        { currency: 'eur', currentPeriodEstimate: 0, outstanding: 900, outstandingCount: 1, paidRecently: 0 },
        { currency: 'usd', currentPeriodEstimate: 250, outstanding: 0, outstandingCount: 0, paidRecently: 0 },
      ]);
    });

    it('gives the grace-period end for past-due subscriptions only', async () => {
      const failedAt = new Date('2026-12-15T00:00:00Z');
      dashboard.getPaymentFailures.mockResolvedValue({
        total: 2,
        items: [
          subscriptionRow({ paymentFailedAt: failedAt }),
          subscriptionRow({
            subscriptionId: 'paused',
            status: BillingStatus.Inactive,
            inactiveReason: BillingInactiveReason.PaymentFailed,
            paymentFailedAt: failedAt,
            inactiveSince: new Date('2026-12-22T00:00:00Z'),
          }),
        ],
      });

      const { paymentFailures } = await sut.getOverview(now);

      expect(paymentFailures.total).toBe(2);
      expect(paymentFailures.items[0]).toMatchObject({
        pausesAt: new Date('2026-12-22T00:00:00Z'),
        inactiveSince: null,
      });
      expect(paymentFailures.items[1]).toMatchObject({
        pausesAt: null,
        inactiveSince: new Date('2026-12-22T00:00:00Z'),
      });
    });

    it('lists only candidates that actually carry a balance', async () => {
      dashboard.getCarryCandidates.mockResolvedValue([
        subscriptionRow(),
        subscriptionRow({ subscriptionId: 'settled' }),
      ]);
      billing.getCarriedOver.mockImplementation((id: never) =>
        Promise.resolve(
          id === 'settled'
            ? { megabyteMonths: 0, chargedMegabyteMonths: 0, periods: 0 }
            : { megabyteMonths: 120, chargedMegabyteMonths: 150, periods: 2, unitAmountDecimal: '0.2' },
        ),
      );

      const { carriedOver } = await sut.getOverview(now);

      expect(billing.getCarriedOver).toHaveBeenCalledWith(
        '00000000-0000-0000-0000-00000000000s',
        new Date('2026-12-01T00:00:00Z'),
      );
      expect(carriedOver).toEqual({
        total: 1,
        items: [
          expect.objectContaining({
            subscriptionId: '00000000-0000-0000-0000-00000000000s',
            periods: 2,
            megabyteMonths: 120,
            amount: 30,
          }),
        ],
      });
    });

    it('scans every candidate batch, counting all balances but returning only the first page', async () => {
      const candidates = Array.from({ length: 230 }, (_, index) => subscriptionRow({ subscriptionId: `sub-${index}` }));
      dashboard.getCarryCandidates.mockImplementation((limit: never, offset: never) =>
        Promise.resolve(candidates.slice(offset, (offset as number) + (limit as number))),
      );
      billing.getCarriedOver.mockImplementation((id: never) =>
        Promise.resolve(
          Number((id as string).slice(4)) % 3 === 2
            ? { megabyteMonths: 120, chargedMegabyteMonths: 150, periods: 1, unitAmountDecimal: '0.2' }
            : { megabyteMonths: 0, chargedMegabyteMonths: 0, periods: 0 },
        ),
      );

      const { carriedOver } = await sut.getOverview(now);

      expect(dashboard.getCarryCandidates.mock.calls).toEqual([
        [100, 0],
        [100, 100],
        [100, 200],
      ]);
      expect(billing.getCarriedOver).toHaveBeenCalledTimes(230);
      expect(carriedOver.total).toBe(76);
      expect(carriedOver.items).toHaveLength(50);
      expect(carriedOver.items[0].subscriptionId).toBe('sub-2');
      expect(carriedOver.items.at(-1)?.subscriptionId).toBe('sub-149');
    });

    it('leaves accounts whose free storage still covers them out of retention', async () => {
      env.BILLING_STARTS_AT = new Date('2026-09-15T00:00:00Z');
      dashboard.getStoppedSubscriptions.mockResolvedValue([
        subscriptionRow({ status: BillingStatus.Inactive, endedAt: new Date('2026-12-01T00:00:00Z') }),
        subscriptionRow({
          subscriptionId: 'uncovered',
          userId: 'uncovered-user',
          status: BillingStatus.Inactive,
          endedAt: new Date('2026-12-01T00:00:00Z'),
        }),
      ]);
      billing.getCurrentEntitlements.mockResolvedValue(
        new Map([
          ['00000000-0000-0000-0000-00000000000u', { withoutSubscription: { endsAt: null }, subscriberOnly: null }],
          [
            'uncovered-user',
            {
              withoutSubscription: { endsAt: null, freeGigabytes: 100, overQuota: true },
              subscriberOnly: { endsAt: null },
            },
          ],
        ]),
      );

      const { retention } = await sut.getOverview(now);

      expect(billing.getCurrentEntitlements).toHaveBeenCalledWith(
        ['00000000-0000-0000-0000-00000000000u', 'uncovered-user'],
        now,
      );
      expect(retention.total).toBe(1);
      expect(retention.items.map((item) => item.subscriptionId)).toEqual(['uncovered']);
    });

    it('keeps covered wallets and their families off the retention list until credit access ends', async () => {
      env.BILLING_STARTS_AT = new Date('2026-09-15T00:00:00Z');
      const accounts = ['member', 'prepaid', 'empty'];
      dashboard.getStoppedSubscriptions.mockResolvedValue(
        accounts.map((userId) =>
          subscriptionRow({
            userId,
            subscriptionId: userId,
            status: BillingStatus.Inactive,
            endedAt: new Date('2026-12-01T00:00:00Z'),
          }),
        ),
      );
      dashboard.getFamilyPayers.mockResolvedValue(new Map([['member', 'owner']]));
      dashboard.getCreditHolderIds.mockResolvedValue(['owner', 'prepaid', 'empty']);
      billing.hasCreditAccess.mockImplementation((id) => Promise.resolve(id !== 'empty'));
      const { retention } = await sut.getOverview(now);
      expect(retention.items.map((item) => item.subscriptionId)).toEqual(['empty']);
    });

    it('dates retention from the pause or the end of access, dropping data already past deletion', async () => {
      dashboard.getStoppedSubscriptions.mockResolvedValue([
        subscriptionRow({
          subscriptionId: 'paused',
          status: BillingStatus.Inactive,
          inactiveReason: BillingInactiveReason.PaymentFailed,
          inactiveSince: new Date('2026-12-10T00:00:00Z'),
        }),
        subscriptionRow({
          subscriptionId: 'ended',
          status: BillingStatus.Inactive,
          endedAt: new Date('2026-10-01T00:00:00Z'),
        }),
        subscriptionRow({
          subscriptionId: 'expired',
          status: BillingStatus.Inactive,
          endedAt: new Date('2026-09-01T00:00:00Z'),
        }),
      ]);
      env.BILLING_STARTS_AT = new Date('2026-09-15T00:00:00Z');
      dashboard.getLatestNotices.mockResolvedValue(
        new Map([
          [
            '00000000-0000-0000-0000-00000000000u',
            { kind: BillingNoticeKind.PaymentPaused, createdAt: new Date('2026-12-10T01:00:00Z') },
          ],
        ]),
      );

      const { retention } = await sut.getOverview(now);

      expect(dashboard.getStoppedSubscriptions).toHaveBeenCalledWith(new Date(now.getTime() - 90 * day));
      expect(retention.total).toBe(2);
      expect(retention.items.map((item) => [item.subscriptionId, item.keptUntil, item.deletedBy])).toEqual([
        ['ended', new Date('2026-10-31T00:00:00Z'), new Date('2026-12-30T00:00:00Z')],
        ['paused', new Date('2027-01-09T00:00:00Z'), new Date('2027-03-10T00:00:00Z')],
      ]);
      expect(retention.items[0].lastNotice).toEqual({
        kind: BillingNoticeKind.PaymentPaused,
        createdAt: new Date('2026-12-10T01:00:00Z'),
      });
    });

    it('skips ended subscriptions when billing has no start date', async () => {
      env.BILLING_STARTS_AT = null;
      dashboard.getStoppedSubscriptions.mockResolvedValue([
        subscriptionRow({ status: BillingStatus.Inactive, endedAt: new Date('2026-12-01T00:00:00Z') }),
      ]);

      const { retention } = await sut.getOverview(now);

      expect(retention).toEqual({ total: 0, items: [] });
      expect(dashboard.getLatestNotices).toHaveBeenCalledWith([]);
    });
  });

  describe('getPaymentFailureDetails', () => {
    it('looks nothing up when the provider is not configured', async () => {
      provider.isEnabled.mockReturnValue(false);

      await expect(sut.getPaymentFailureDetails()).resolves.toEqual({ enabled: false, unavailable: 0, items: [] });
      expect(dashboard.getPaymentFailures).not.toHaveBeenCalled();
    });

    it('asks the provider about a bounded page of its own subscriptions and counts failed lookups', async () => {
      dashboard.getPaymentFailures.mockResolvedValue({
        total: 4,
        items: [
          subscriptionRow({ subscriptionId: 'a', providerSubscriptionId: 'sub_a' }),
          subscriptionRow({ subscriptionId: 'b', providerSubscriptionId: 'sub_b' }),
          subscriptionRow({ subscriptionId: 'c', providerSubscriptionId: 'sub_c' }),
          subscriptionRow({ subscriptionId: 'd', provider: BillingProviderName.Fake }),
        ],
      });
      const failure = {
        amountDue: 4200,
        currency: 'usd',
        paymentUrl: 'https://invoice.example/a',
        card: { brand: 'visa', last4: '4242' },
        reason: 'Your card was declined.',
        needsAuthentication: false,
      };
      provider.getPaymentFailure.mockImplementation((id) =>
        id === 'sub_a'
          ? Promise.resolve(failure)
          : id === 'sub_b'
            ? Promise.resolve(null)
            : Promise.reject(new Error('down')),
      );

      const details = await sut.getPaymentFailureDetails();

      expect(dashboard.getPaymentFailures).toHaveBeenCalledWith(20);
      expect(provider.getPaymentFailure).toHaveBeenCalledTimes(3);
      expect(details).toEqual({ enabled: true, unavailable: 1, items: [{ subscriptionId: 'a', ...failure }] });
    });
  });
});
