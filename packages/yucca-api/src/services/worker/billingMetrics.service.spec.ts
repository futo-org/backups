import { jest } from '@jest/globals';
import { BillingMetricsService } from './billingMetrics.service.js';

describe(BillingMetricsService.name, () => {
  const logger = { error: jest.fn() };
  const subscriptions = { countOpenByStatus: jest.fn<() => Promise<unknown>>() };
  const provider = { name: 'stripe' };
  const gauge = { record: jest.fn() };
  const metricService = { getGauge: jest.fn(() => gauge) };

  const service = () =>
    new BillingMetricsService(logger as never, subscriptions as never, provider as never, metricService as never);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('records every status of the configured provider, zero-filling the missing ones', async () => {
    subscriptions.countOpenByStatus.mockResolvedValue([{ provider: 'stripe', status: 'active', count: 42 }]);

    await service().sync();

    expect(metricService.getGauge).toHaveBeenCalledWith('billing_subscriptions', expect.anything());
    expect(gauge.record).toHaveBeenCalledTimes(3);
    expect(gauge.record).toHaveBeenCalledWith(42, { provider: 'stripe', status: 'active' });
    expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'stripe', status: 'new' });
    expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'stripe', status: 'inactive' });
  });

  it('also records subscriptions left with another provider', async () => {
    subscriptions.countOpenByStatus.mockResolvedValue([{ provider: 'fake', status: 'inactive', count: 2 }]);

    await service().sync();

    expect(gauge.record).toHaveBeenCalledTimes(6);
    expect(gauge.record).toHaveBeenCalledWith(2, { provider: 'fake', status: 'inactive' });
    expect(gauge.record).toHaveBeenCalledWith(0, { provider: 'stripe', status: 'active' });
  });

  it('records nothing when the count fails', async () => {
    subscriptions.countOpenByStatus.mockRejectedValue(new Error('db down'));

    await service().sync();

    expect(gauge.record).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });
});
