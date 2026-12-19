import { jest } from '@jest/globals';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { BillingSubscription } from 'src/types/billing.js';

const anchor = new Date('2027-01-31T10:00:00Z');

const serviceSyncing = (synced: Partial<BillingSubscription> | undefined) => {
  const service = new BillingSubscriptionService(
    {} as never,
    {} as never,
    {} as never,
    { name: 'stripe' } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const sync = jest.spyOn(service, 'syncSubscription').mockResolvedValue(synced as BillingSubscription | undefined);

  return { service, sync };
};

describe(BillingSubscriptionService.name, () => {
  describe('billingCycleAnchorOf', () => {
    it('uses the stored billing cycle anchor without asking the provider', async () => {
      const { service, sync } = serviceSyncing(undefined);

      await expect(
        service.billingCycleAnchorOf({ providerSubscriptionId: 'sub_1', billingCycleAnchor: anchor }),
      ).resolves.toEqual(anchor);
      expect(sync).not.toHaveBeenCalled();
    });

    it('syncs a subscription stored without an anchor and uses the anchor it then has', async () => {
      const { service, sync } = serviceSyncing({ billingCycleAnchor: anchor });

      await expect(
        service.billingCycleAnchorOf({ providerSubscriptionId: 'sub_1', billingCycleAnchor: null }),
      ).resolves.toEqual(anchor);
      expect(sync).toHaveBeenCalledWith('sub_1', expect.any(String));
    });

    it.each([
      ['still has no anchor', { billingCycleAnchor: null }],
      ['cannot be synced', undefined],
    ])('fails when a subscription stored without an anchor %s', async (_, synced) => {
      const { service } = serviceSyncing(synced);

      await expect(
        service.billingCycleAnchorOf({ providerSubscriptionId: 'sub_1', billingCycleAnchor: null }),
      ).rejects.toThrow('Subscription sub_1 has no billing cycle anchor, even after syncing it from stripe');
    });
  });
});
