import { jest } from '@jest/globals';
import { BillingStatus } from 'src/schema/enum.js';
import { ImportBilling } from './billing.js';

type Dependencies = ConstructorParameters<typeof ImportBilling>;
describe('Import payment gate', () => {
  const subscription = {
    status: BillingStatus.Active,
    endedAt: null,
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
    billingCustomerId: 'customer',
    providerSubscriptionId: 'sub',
    paymentFailedAt: null,
  };
  function setup(overrides: { payer?: string; sub?: object | null; card?: boolean; disabled?: boolean } = {}) {
    const verify = jest.fn(() => Promise.resolve(overrides.card ?? true));
    const dependencies = [
      { getPayerId: () => Promise.resolve(overrides.payer ?? 'owner') },
      {},
      { getCustomerByUser: () => Promise.resolve({ id: 'customer', providerCustomerId: 'provider-customer' }) },
      {
        getLatestSubscriptionByUser: () =>
          Promise.resolve(overrides.sub === null ? undefined : { ...subscription, ...overrides.sub }),
      },
      { isEnabled: () => true, hasImportPayment: verify },
      {
        getById: () => Promise.resolve({ disabled: overrides.disabled }),
        getFeatureOverrides: () =>
          Promise.resolve(['billing', 'connection-restic', 'restic-import'].map((flag) => ({ flag, value: true }))),
        getTestingGroupScopes: () => Promise.resolve([]),
      },
    ] as unknown as Dependencies;
    return { gate: new ImportBilling(...dependencies), verify };
  }
  it.each([
    { payer: 'family-owner' },
    { disabled: true },
    { sub: null },
    { sub: { paymentFailedAt: new Date() } },
    { sub: { currentPeriodEnd: new Date(0) } },
    { sub: { endedAt: new Date() } },
    { sub: { billingCustomerId: 'other' } },
  ])('rejects an ineligible account before contacting Stripe %j', async (options) => {
    const { gate, verify } = setup(options);
    expect(await gate.check('owner')).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });
  it.each([false, true])('requires a live provider payment method at admission (available %s)', async (card) => {
    const { gate, verify } = setup({ card });
    expect(await gate.check('owner')).toBe(card);
    expect(verify).toHaveBeenCalledWith('provider-customer', 'sub');
    expect(await gate.check('owner', false)).toBe(true);
    expect(verify).toHaveBeenCalledTimes(1);
  });
});
