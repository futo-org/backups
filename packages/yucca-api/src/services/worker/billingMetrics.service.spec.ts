import { jest } from '@jest/globals';
import { MB, MB_PER_TB } from 'src/constants.js';
import { BillingNoticeKind } from 'src/schema/enum.js';
import { estimateMonthlyCost } from 'src/utils/billing.js';
import { BillingMetricsService } from './billingMetrics.service.js';

const TB = MB * MB_PER_TB;

const open = (id: string, currency: string) => ({
  id,
  currency,
  currentPeriodStart: new Date(0),
  currentPeriodEnd: new Date(1),
});

describe(BillingMetricsService.name, () => {
  const logger = { error: jest.fn() };
  const subscriptions = {
    countOpenByStatus: jest.fn<() => Promise<unknown>>(),
    getActiveSubscriberUsage: jest.fn<() => Promise<unknown>>(),
  };
  const entitlements = { getGrants: jest.fn<(userIds: string[]) => Promise<unknown>>() };
  const provider = {
    name: 'stripe',
    isEnabled: jest.fn(() => true),
    getCurrentPrice: jest.fn<(priceId?: string) => Promise<unknown>>(),
  };
  const metrics = {
    freeStorage: jest.fn(() => Promise.resolve([])),
    countOpenSubscriptionsByState: jest.fn<() => Promise<unknown>>(),
    countEndedSubscriptions: jest.fn<(since: Date) => Promise<unknown>>(),
    countUpcoming: jest.fn<() => Promise<unknown>>(),
    countCustomers: jest.fn<() => Promise<number>>(),
    countEntitledUsers: jest.fn<() => Promise<number>>(),
    sumOutstandingStatements: jest.fn<() => Promise<unknown>>(),
    sumRecentStatements: jest.fn<(from: Date, until: Date) => Promise<unknown>>(),
    getUsageReportingHealth: jest.fn<() => Promise<unknown>>(),
    storageCredits: jest.fn<() => Promise<unknown>>(),
    countNoticesByKind: jest.fn<(since: Date) => Promise<unknown>>(),
    getOpenSubscriptions: jest.fn<() => Promise<unknown>>(),
  };
  const billing = { estimate: jest.fn<(id: string) => Promise<unknown>>() };
  const gauges: Record<string, { record: jest.Mock }> = {};
  const metricService = {
    getGauge: jest.fn((name: string) => (gauges[name] = { record: jest.fn() })),
  };

  const service = () =>
    new BillingMetricsService(
      logger as never,
      subscriptions as never,
      entitlements as never,
      provider as never,
      metrics as never,
      billing as never,
      metricService as never,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    provider.isEnabled.mockReturnValue(true);
    provider.getCurrentPrice.mockImplementation((priceId) =>
      Promise.resolve(
        priceId === 'price_eur'
          ? { perTerabyteMonth: '500', currency: 'eur' }
          : { perTerabyteMonth: '600', currency: 'usd' },
      ),
    );
    subscriptions.countOpenByStatus.mockResolvedValue([]);
    subscriptions.getActiveSubscriberUsage.mockResolvedValue([]);
    entitlements.getGrants.mockResolvedValue(new Map());
    metrics.countOpenSubscriptionsByState.mockResolvedValue([]);
    metrics.countEndedSubscriptions.mockResolvedValue([]);
    metrics.countUpcoming.mockResolvedValue({ renewals: 0, cancellations: 0 });
    metrics.countCustomers.mockResolvedValue(0);
    metrics.countEntitledUsers.mockResolvedValue(0);
    metrics.sumOutstandingStatements.mockResolvedValue([]);
    metrics.sumRecentStatements.mockResolvedValue([]);
    metrics.getUsageReportingHealth.mockResolvedValue({ unreported: 0, failing: 0, oldestCreatedAt: null });
    metrics.storageCredits.mockResolvedValue([]);
    metrics.countNoticesByKind.mockResolvedValue([]);
    metrics.getOpenSubscriptions.mockResolvedValue([]);
  });

  it('exposes credit amounts separately from free storage bytes, using only the source and kind', async () => {
    metrics.storageCredits.mockResolvedValue([
      { id: 'offer-id', issued: 1_000_000, spent: 500_000, available: 350_000 },
    ]);
    await service().sync();
    expect(gauges.billing_storage_credit_megabyte_months.record.mock.calls).toEqual([
      [1_000_000, { offer_id: 'offer-id', kind: 'issued' }],
      [500_000, { offer_id: 'offer-id', kind: 'spent' }],
      [350_000, { offer_id: 'offer-id', kind: 'available' }],
    ]);
  });

  describe('billing_subscriptions', () => {
    it('records every status, zero-filling the missing ones', async () => {
      subscriptions.countOpenByStatus.mockResolvedValue([{ status: 'active', count: 42 }]);

      await service().sync();

      const gauge = gauges['billing_subscriptions'];
      expect(gauge.record).toHaveBeenCalledTimes(3);
      expect(gauge.record).toHaveBeenCalledWith(42, { status: 'active' });
      expect(gauge.record).toHaveBeenCalledWith(0, { status: 'new' });
      expect(gauge.record).toHaveBeenCalledWith(0, { status: 'inactive' });
    });

    it('records nothing when the count fails', async () => {
      subscriptions.countOpenByStatus.mockRejectedValue(new Error('db down'));

      await service().sync();

      expect(gauges['billing_subscriptions'].record).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('billing_expected_monthly_revenue', () => {
    it("sums each payer's estimated monthly cost per currency, in major units", async () => {
      subscriptions.getActiveSubscriberUsage.mockResolvedValue([
        { userId: 'a', providerPriceId: 'price_usd', billableBytes: 2 * TB, storedBytes: 2 * TB },
        { userId: 'b', providerPriceId: 'price_usd', billableBytes: 0, storedBytes: 0 },
        { userId: 'c', providerPriceId: 'price_eur', billableBytes: 3 * TB, storedBytes: 3 * TB },
      ]);

      await service().sync();

      const gauge = gauges['billing_expected_monthly_revenue'];
      const usd = estimateMonthlyCost(2 * TB, '600') + estimateMonthlyCost(0, '600');
      expect(gauge.record).toHaveBeenCalledTimes(2);
      expect(gauge.record).toHaveBeenCalledWith(usd / 100, { currency: 'usd' });
      expect(gauge.record).toHaveBeenCalledWith(estimateMonthlyCost(3 * TB, '500') / 100, { currency: 'eur' });
      const storage = gauges['billing_paying_storage_bytes'];
      expect(storage.record).toHaveBeenCalledWith(2 * TB, { currency: 'usd' });
      expect(storage.record).toHaveBeenCalledWith(3 * TB, { currency: 'eur' });
      expect(provider.getCurrentPrice).toHaveBeenCalledTimes(3);
    });

    it('projects revenue only on storage above a quota', async () => {
      subscriptions.getActiveSubscriberUsage.mockResolvedValue([
        { userId: 'a', providerPriceId: 'price_usd', billableBytes: 2 * TB, storedBytes: 2 * TB },
        { userId: 'b', providerPriceId: 'price_usd', billableBytes: TB, storedBytes: TB },
      ]);
      const grant = { createdAt: new Date(0), endsAt: null, revokedAt: null, freeGigabytes: 1000 };
      entitlements.getGrants.mockResolvedValue(
        new Map([
          ['a', [grant]],
          ['b', [grant]],
        ]),
      );

      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).toHaveBeenCalledWith(
        estimateMonthlyCost(TB, '600') / 100,
        { currency: 'usd' },
      );
      expect(gauges['billing_paying_storage_bytes'].record).toHaveBeenCalledWith(2 * TB, { currency: 'usd' });
    });

    it('includes the base price in projected revenue even for unlimited bonus storage', async () => {
      subscriptions.getActiveSubscriberUsage.mockResolvedValue([
        { userId: 'a', providerPriceId: 'price_usd', billableBytes: TB, storedBytes: TB },
      ]);
      const bonus = {
        createdAt: new Date(0),
        endsAt: null,
        revokedAt: null,
        freeGigabytes: null,
        requiresSubscription: true,
        keepMinimum: true,
      };
      entitlements.getGrants.mockResolvedValue(new Map([['a', [bonus]]]));
      await service().sync();
      expect(gauges['billing_expected_monthly_revenue'].record).toHaveBeenCalledWith(
        estimateMonthlyCost(0, '600') / 100,
        { currency: 'usd' },
      );
    });

    it('leaves out payers with an entitlement', async () => {
      subscriptions.getActiveSubscriberUsage.mockResolvedValue([
        { userId: 'a', providerPriceId: 'price_usd', billableBytes: 2 * TB, storedBytes: 2 * TB },
        { userId: 'b', providerPriceId: 'price_usd', billableBytes: 5 * TB, storedBytes: 5 * TB },
      ]);
      entitlements.getGrants.mockResolvedValue(
        new Map([['b', [{ createdAt: new Date(0), endsAt: null, revokedAt: null, freeGigabytes: null }]]]),
      );

      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).toHaveBeenCalledWith(
        estimateMonthlyCost(2 * TB, '600') / 100,
        { currency: 'usd' },
      );
    });

    it("records zero in the configured price's currency when nobody pays", async () => {
      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).toHaveBeenCalledWith(0, { currency: 'usd' });
    });

    it('zeroes a currency whose last payer left since the previous sync', async () => {
      const metrics = service();
      subscriptions.getActiveSubscriberUsage.mockResolvedValueOnce([
        { userId: 'c', providerPriceId: 'price_eur', billableBytes: 3 * TB, storedBytes: 3 * TB },
      ]);
      await metrics.sync();
      gauges['billing_expected_monthly_revenue'].record.mockClear();

      await metrics.sync();

      const gauge = gauges['billing_expected_monthly_revenue'];
      expect(gauge.record).toHaveBeenCalledTimes(2);
      expect(gauge.record).toHaveBeenCalledWith(0, { currency: 'eur' });
      expect(gauges['billing_paying_storage_bytes'].record).toHaveBeenLastCalledWith(0, { currency: 'eur' });
      expect(gauge.record).toHaveBeenCalledWith(0, { currency: 'usd' });
    });

    it('records nothing when billing is disabled', async () => {
      provider.isEnabled.mockReturnValue(false);

      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).not.toHaveBeenCalled();
      expect(gauges['billing_paying_storage_bytes'].record).not.toHaveBeenCalled();
      expect(subscriptions.getActiveSubscriberUsage).not.toHaveBeenCalled();
    });

    it('records nothing when a price cannot be read, still counting subscriptions', async () => {
      subscriptions.getActiveSubscriberUsage.mockResolvedValue([
        { userId: 'a', providerPriceId: 'price_gone', billableBytes: TB, storedBytes: TB },
      ]);
      provider.getCurrentPrice.mockImplementation((priceId) =>
        priceId === 'price_gone'
          ? Promise.reject(new Error('No such price'))
          : Promise.resolve({ perTerabyteMonth: '600', currency: 'usd' }),
      );

      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).not.toHaveBeenCalled();
      expect(gauges['billing_paying_storage_bytes'].record).not.toHaveBeenCalled();
      expect(gauges['billing_subscriptions'].record).toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('billing_subscription_states', () => {
    it('splits open subscriptions into exclusive states, zero-filling the missing ones', async () => {
      metrics.countOpenSubscriptionsByState.mockResolvedValue([
        { status: 'active', inactiveReason: null, pastDue: false, cancelling: false, count: 5 },
        { status: 'active', inactiveReason: null, pastDue: true, cancelling: false, count: 2 },
        { status: 'active', inactiveReason: null, pastDue: true, cancelling: true, count: 1 },
        { status: 'active', inactiveReason: null, pastDue: false, cancelling: true, count: 3 },
        { status: 'inactive', inactiveReason: 'payment_failed', pastDue: true, cancelling: false, count: 4 },
        { status: 'new', inactiveReason: null, pastDue: false, cancelling: false, count: 6 },
      ]);

      await service().sync();

      const gauge = gauges['billing_subscription_states'];
      expect(gauge.record).toHaveBeenCalledTimes(6);
      expect(gauge.record).toHaveBeenCalledWith(5, { state: 'active' });
      expect(gauge.record).toHaveBeenCalledWith(3, { state: 'past_due' });
      expect(gauge.record).toHaveBeenCalledWith(3, { state: 'cancel_scheduled' });
      expect(gauge.record).toHaveBeenCalledWith(4, { state: 'paused' });
      expect(gauge.record).toHaveBeenCalledWith(6, { state: 'incomplete' });
      expect(gauge.record).toHaveBeenCalledWith(0, { state: 'inactive' });
    });

    it('records ended subscriptions by reason, and the coming week of renewals and cancellations', async () => {
      metrics.countEndedSubscriptions.mockResolvedValue([
        { inactiveReason: 'cancelled', count: 2 },
        { inactiveReason: null, count: 1 },
      ]);
      metrics.countUpcoming.mockResolvedValue({ renewals: 7, cancellations: 1 });

      await service().sync();

      const ended = gauges['billing_subscriptions_ended_30d'];
      expect(ended.record).toHaveBeenCalledWith(2, { reason: 'cancelled' });
      expect(ended.record).toHaveBeenCalledWith(0, { reason: 'payment_failed' });
      expect(ended.record).toHaveBeenCalledWith(1, { reason: 'none' });
      expect(gauges['billing_renewals_next_7d'].record).toHaveBeenCalledWith(7);
      expect(gauges['billing_cancellations_next_7d'].record).toHaveBeenCalledWith(1);
    });

    it('records nothing when a count fails, still counting the rest', async () => {
      metrics.countUpcoming.mockRejectedValue(new Error('db down'));

      await service().sync();

      expect(gauges['billing_subscription_states'].record).not.toHaveBeenCalled();
      expect(gauges['billing_customers'].record).toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('billing_customers and billing_entitled_users', () => {
    it('records the counts', async () => {
      metrics.countCustomers.mockResolvedValue(12);
      metrics.countEntitledUsers.mockResolvedValue(3);

      await service().sync();

      expect(gauges['billing_customers'].record).toHaveBeenCalledWith(12);
      expect(gauges['billing_entitled_users'].record).toHaveBeenCalledWith(3);
    });
  });

  describe('billing_statements', () => {
    it('records outstanding and recent statements per currency and status, in major units', async () => {
      metrics.sumOutstandingStatements.mockResolvedValue([{ currency: 'usd', status: 'open', count: 2, total: 1250 }]);
      metrics.sumRecentStatements.mockResolvedValue([
        { currency: 'usd', status: 'paid', total: 9900 },
        { currency: 'jpy', status: 'paid', total: 500 },
      ]);

      await service().sync();

      const count = gauges['billing_statements_outstanding'];
      expect(count.record).toHaveBeenCalledWith(2, { currency: 'usd', status: 'open' });
      expect(count.record).toHaveBeenCalledWith(0, { currency: 'usd', status: 'uncollectible' });
      expect(gauges['billing_statements_outstanding_amount'].record).toHaveBeenCalledWith(12.5, {
        currency: 'usd',
        status: 'open',
      });
      const recent = gauges['billing_statements_amount_30d'];
      expect(recent.record).toHaveBeenCalledWith(99, { currency: 'usd', status: 'paid' });
      expect(recent.record).toHaveBeenCalledWith(500, { currency: 'jpy', status: 'paid' });
      const [from, until] = metrics.sumRecentStatements.mock.calls[0];
      expect(until.getTime() - from.getTime()).toBe(30 * 24 * 60 * 60 * 1000);
    });

    it('zeroes a series that disappeared since the previous sync', async () => {
      const metricsService = service();
      metrics.sumOutstandingStatements.mockResolvedValueOnce([
        { currency: 'eur', status: 'uncollectible', count: 1, total: 700 },
      ]);
      await metricsService.sync();
      gauges['billing_statements_outstanding_amount'].record.mockClear();

      await metricsService.sync();

      const gauge = gauges['billing_statements_outstanding_amount'];
      expect(gauge.record).toHaveBeenCalledTimes(2);
      expect(gauge.record).toHaveBeenCalledWith(0, { currency: 'eur', status: 'open' });
      expect(gauge.record).toHaveBeenCalledWith(0, { currency: 'eur', status: 'uncollectible' });
    });
  });

  describe('billing_usage', () => {
    it('records unreported usage, failures and the age of the oldest record', async () => {
      metrics.getUsageReportingHealth.mockResolvedValue({
        unreported: 3,
        failing: 1,
        oldestCreatedAt: new Date(Date.now() - 7_200_000),
      });

      await service().sync();

      expect(gauges['billing_usage_unreported_days'].record).toHaveBeenCalledWith(3);
      expect(gauges['billing_usage_report_failures'].record).toHaveBeenCalledWith(1);
      const [[age]] = gauges['billing_usage_unreported_oldest_age_seconds'].record.mock.calls as [number][];
      expect(age).toBeGreaterThanOrEqual(7200);
      expect(age).toBeLessThan(7300);
    });

    it('records a zero age when everything is reported', async () => {
      await service().sync();

      expect(gauges['billing_usage_unreported_oldest_age_seconds'].record).toHaveBeenCalledWith(0);
    });
  });

  describe('billing_notices_recorded', () => {
    it('records every kind over 24 hours and 30 days', async () => {
      metrics.countNoticesByKind.mockImplementation((since) =>
        Promise.resolve([{ kind: 'payment_failed', count: Date.now() - since.getTime() > 172_800_000 ? 9 : 1 }]),
      );

      await service().sync();

      expect(gauges['billing_notices_recorded_24h'].record).toHaveBeenCalledWith(1, { kind: 'payment_failed' });
      expect(gauges['billing_notices_recorded_24h'].record).toHaveBeenCalledWith(0, { kind: 'reminder' });
      expect(gauges['billing_notices_recorded_30d'].record).toHaveBeenCalledWith(9, { kind: 'payment_failed' });
      expect(gauges['billing_notices_recorded_30d'].record).toHaveBeenCalledWith(0, { kind: 'allowance_exceeded' });
      expect(gauges['billing_notices_recorded_30d'].record).toHaveBeenCalledTimes(
        Object.values(BillingNoticeKind).length,
      );
    });
  });

  describe('billing_current_period_estimate', () => {
    it('sums the open periods per currency, with what they carry over', async () => {
      metrics.getOpenSubscriptions.mockResolvedValue([open('a', 'usd'), open('b', 'usd'), open('c', 'eur')]);
      billing.estimate.mockImplementation((id) =>
        Promise.resolve(
          id === 'a'
            ? { amount: 1000, carriedOverAmount: 300, carriedOverPeriods: 1 }
            : { amount: 450, carriedOverAmount: 0, carriedOverPeriods: 0 },
        ),
      );

      await service().syncOpenPeriods();

      expect(gauges['billing_current_period_estimate'].record).toHaveBeenCalledWith(14.5, { currency: 'usd' });
      expect(gauges['billing_current_period_estimate'].record).toHaveBeenCalledWith(4.5, { currency: 'eur' });
      expect(gauges['billing_carried_over_amount'].record).toHaveBeenCalledWith(3, { currency: 'usd' });
      expect(gauges['billing_carried_over_subscriptions'].record).toHaveBeenCalledWith(1, { currency: 'usd' });
      expect(gauges['billing_carried_over_subscriptions'].record).toHaveBeenCalledWith(0, { currency: 'eur' });
    });

    it('records nothing when an estimate fails', async () => {
      metrics.getOpenSubscriptions.mockResolvedValue([open('a', 'usd')]);
      billing.estimate.mockRejectedValue(new Error('db down'));

      await service().syncOpenPeriods();

      expect(gauges['billing_current_period_estimate'].record).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });
  });
});
