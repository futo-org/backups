import { jest } from '@jest/globals';
import { MB, MB_PER_TB } from 'src/constants.js';
import { estimateMonthlyCost } from 'src/utils/billing.js';
import { BillingMetricsService } from './billingMetrics.service.js';

const TB = MB * MB_PER_TB;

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
  });

  describe('billing_subscriptions', () => {
    it('records every status of the configured provider, zero-filling the missing ones', async () => {
      subscriptions.countOpenByStatus.mockResolvedValue([{ provider: 'stripe', status: 'active', count: 42 }]);

      await service().sync();

      const gauge = gauges['billing_subscriptions'];
      expect(gauge.record).toHaveBeenCalledTimes(3);
      expect(gauge.record).toHaveBeenCalledWith(42, { provider: 'stripe', status: 'active' });
      expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'stripe', status: 'new' });
      expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'stripe', status: 'inactive' });
    });

    it('also records subscriptions left with another provider', async () => {
      subscriptions.countOpenByStatus.mockResolvedValue([{ provider: 'fake', status: 'inactive', count: 2 }]);

      await service().sync();

      const gauge = gauges['billing_subscriptions'];
      expect(gauge.record).toHaveBeenCalledTimes(6);
      expect(gauge.record).toHaveBeenCalledWith(2, { provider: 'fake', status: 'inactive' });
      expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'stripe', status: 'active' });
    });

    it('zeroes a provider whose last subscription ended since the previous sync', async () => {
      const metrics = service();
      subscriptions.countOpenByStatus.mockResolvedValueOnce([{ provider: 'fake', status: 'active', count: 2 }]);
      await metrics.sync();
      gauges['billing_subscriptions'].record.mockClear();

      await metrics.sync();

      const gauge = gauges['billing_subscriptions'];
      expect(gauge.record).toHaveBeenCalledTimes(6);
      expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'fake', status: 'active' });
      expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'fake', status: 'new' });
      expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'fake', status: 'inactive' });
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
        { userId: 'a', providerPriceId: 'price_usd', billableBytes: 2 * TB },
        { userId: 'b', providerPriceId: 'price_usd', billableBytes: 0 },
        { userId: 'c', providerPriceId: 'price_eur', billableBytes: 3 * TB },
      ]);

      await service().sync();

      const gauge = gauges['billing_expected_monthly_revenue'];
      const usd = estimateMonthlyCost(2 * TB, '600') + estimateMonthlyCost(0, '600');
      expect(gauge.record).toHaveBeenCalledTimes(2);
      expect(gauge.record).toHaveBeenCalledWith(usd / 100, { provider: 'stripe', currency: 'usd' });
      expect(gauge.record).toHaveBeenCalledWith(estimateMonthlyCost(3 * TB, '500') / 100, {
        provider: 'stripe',
        currency: 'eur',
      });
      expect(provider.getCurrentPrice).toHaveBeenCalledTimes(3);
    });

    it('leaves out payers with an entitlement', async () => {
      subscriptions.getActiveSubscriberUsage.mockResolvedValue([
        { userId: 'a', providerPriceId: 'price_usd', billableBytes: 2 * TB },
        { userId: 'b', providerPriceId: 'price_usd', billableBytes: 5 * TB },
      ]);
      entitlements.getGrants.mockResolvedValue(
        new Map([['b', [{ createdAt: new Date(0), endsAt: null, revokedAt: null }]]]),
      );

      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).toHaveBeenCalledWith(
        estimateMonthlyCost(2 * TB, '600') / 100,
        { provider: 'stripe', currency: 'usd' },
      );
    });

    it("records zero in the configured price's currency when nobody pays", async () => {
      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).toHaveBeenCalledWith(0, {
        provider: 'stripe',
        currency: 'usd',
      });
    });

    it('zeroes a currency whose last payer left since the previous sync', async () => {
      const metrics = service();
      subscriptions.getActiveSubscriberUsage.mockResolvedValueOnce([
        { userId: 'c', providerPriceId: 'price_eur', billableBytes: 3 * TB },
      ]);
      await metrics.sync();
      gauges['billing_expected_monthly_revenue'].record.mockClear();

      await metrics.sync();

      const gauge = gauges['billing_expected_monthly_revenue'];
      expect(gauge.record).toHaveBeenCalledTimes(2);
      expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'stripe', currency: 'eur' });
      expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'stripe', currency: 'usd' });
    });

    it('records nothing when billing is disabled', async () => {
      provider.isEnabled.mockReturnValue(false);

      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).not.toHaveBeenCalled();
      expect(subscriptions.getActiveSubscriberUsage).not.toHaveBeenCalled();
    });

    it('records nothing when a price cannot be read, still counting subscriptions', async () => {
      subscriptions.getActiveSubscriberUsage.mockResolvedValue([
        { userId: 'a', providerPriceId: 'price_gone', billableBytes: TB },
      ]);
      provider.getCurrentPrice.mockImplementation((priceId) =>
        priceId === 'price_gone'
          ? Promise.reject(new Error('No such price'))
          : Promise.resolve({ perTerabyteMonth: '600', currency: 'usd' }),
      );

      await service().sync();

      expect(gauges['billing_expected_monthly_revenue'].record).not.toHaveBeenCalled();
      expect(gauges['billing_subscriptions'].record).toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });
  });
});
