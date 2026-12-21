import { jest } from '@jest/globals';
import { ConflictException } from '@nestjs/common';
import { BillingStatus } from 'src/schema/enum.js';
import { BillingAdminService } from 'src/services/admin/billingAdmin.service.js';

describe(BillingAdminService.name, () => {
  const request = { userId: 'user-1', staffSub: 'staff-sub', reason: 'GDPR request' };
  const customer = { id: 'customer-1', provider: 'stripe' };
  const openSubscription = { providerSubscriptionId: 'sub_1', status: BillingStatus.Active, endedAt: null };

  let customers: { getCustomerByUser: jest.Mock; getOpenCheckouts: jest.Mock; markCheckoutClosed: jest.Mock };
  let subscriptions: { getLatestSubscription: jest.Mock; recordStaffAction: jest.Mock };
  let provider: { name: string; isEnabled: jest.Mock; closeCheckout: jest.Mock; cancelNowAndInvoice: jest.Mock };
  let sync: { syncSubscription: jest.Mock };
  let sut: BillingAdminService;

  beforeEach(() => {
    customers = {
      getCustomerByUser: jest.fn().mockResolvedValue(customer as never),
      getOpenCheckouts: jest.fn().mockResolvedValue([] as never),
      markCheckoutClosed: jest.fn(),
    };
    subscriptions = { getLatestSubscription: jest.fn(), recordStaffAction: jest.fn() };
    provider = {
      name: 'stripe',
      isEnabled: jest.fn().mockReturnValue(true),
      closeCheckout: jest.fn(),
      cancelNowAndInvoice: jest.fn(),
    };
    sync = { syncSubscription: jest.fn() };
    sut = new BillingAdminService(
      {} as never,
      customers as never,
      subscriptions as never,
      provider as never,
      sync as never,
    );
  });

  describe('closeForAccountDeletion', () => {
    it('does nothing for a user without billing, even with billing disabled', async () => {
      provider.isEnabled.mockReturnValue(false);
      customers.getCustomerByUser.mockResolvedValue(undefined as never);

      await expect(sut.closeForAccountDeletion(request)).resolves.toBeUndefined();
    });

    it('allows a customer with nothing open while billing is disabled', async () => {
      provider.isEnabled.mockReturnValue(false);
      subscriptions.getLatestSubscription.mockResolvedValue({ ...openSubscription, endedAt: new Date() } as never);

      await expect(sut.closeForAccountDeletion(request)).resolves.toBeUndefined();
    });

    it('refuses an open subscription it cannot cancel because billing is disabled', async () => {
      provider.isEnabled.mockReturnValue(false);
      subscriptions.getLatestSubscription.mockResolvedValue(openSubscription as never);

      await expect(sut.closeForAccountDeletion(request)).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses an open checkout held by another provider', async () => {
      customers.getCustomerByUser.mockResolvedValue({ ...customer, provider: 'fake' } as never);
      customers.getOpenCheckouts.mockResolvedValue([{ id: 'checkout-1', providerCheckoutId: 'cs_1' }] as never);

      await expect(sut.closeForAccountDeletion(request)).rejects.toBeInstanceOf(ConflictException);
      expect(provider.closeCheckout).not.toHaveBeenCalled();
    });

    it('closes open checkouts and ends the subscription now', async () => {
      customers.getOpenCheckouts.mockResolvedValue([{ id: 'checkout-1', providerCheckoutId: 'cs_1' }] as never);
      subscriptions.getLatestSubscription.mockResolvedValue(openSubscription as never);

      await sut.closeForAccountDeletion(request);

      expect(provider.closeCheckout).toHaveBeenCalledWith('cs_1');
      expect(customers.markCheckoutClosed).toHaveBeenCalledWith('checkout-1');
      expect(provider.cancelNowAndInvoice).toHaveBeenCalledWith('sub_1');
      expect(sync.syncSubscription).toHaveBeenCalledWith('sub_1', 'staff billing operation');
    });
  });
});
