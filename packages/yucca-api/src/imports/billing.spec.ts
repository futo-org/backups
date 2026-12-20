import { jest } from '@jest/globals';
import { env } from 'src/env.js';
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
  function setup(
    overrides: {
      payer?: string;
      sub?: object | null;
      card?: boolean;
      disabled?: boolean;
      usage?: number;
      freeGigabytes?: number;
    } = {},
  ) {
    const verify = jest.fn(() => Promise.resolve(overrides.card ?? true));
    const dependencies = [
      {
        getPayerId: () => Promise.resolve(overrides.payer ?? 'owner'),
        getEntitlement: () =>
          Promise.resolve(
            overrides.freeGigabytes === undefined
              ? null
              : {
                  endsAt: null,
                  freeGigabytes: overrides.freeGigabytes,
                },
          ),
      },
      { sumBillableBytes: () => Promise.resolve(overrides.usage ?? 0) },
      { getCustomerByUser: () => Promise.resolve({ id: 'customer', providerCustomerId: 'provider-customer' }) },
      {
        getLatestSubscriptionByUser: () =>
          Promise.resolve(overrides.sub === null ? undefined : { ...subscription, ...overrides.sub }),
      },
      {
        isEnabled: () => true,
        hasImportPayment: verify,
        getCurrentPrice: () => Promise.resolve({ currency: 'usd', perTerabyteMonth: '600' }),
      },
      {
        getById: () => Promise.resolve({ disabled: overrides.disabled }),
        getFeatureOverrides: () =>
          Promise.resolve(['billing', 'connection-restic', 'restic-import'].map((flag) => ({ flag, value: true }))),
        getTestingGroupScopes: () => Promise.resolve([]),
      },
    ] as unknown as Dependencies;
    return { gate: new ImportBilling(...dependencies), verify };
  }
  describe('monthly storage estimate', () => {
    const item = {
      id: 'candidate',
      prefix: '',
      bytes: 100_000_000_000,
      count: 1,
      snapshots: 1,
      reason: '',
      digest: 'digest',
    };
    beforeEach(() => {
      jest.replaceProperty(env, 'BILLING_MINIMUM_MEGABYTE_MONTHS', 500_000);
      jest.replaceProperty(env, 'BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE', null);
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });
    it('charges only the portion above the existing minimum', async () => {
      const { gate } = setup({ usage: 100_000_000_000 });
      expect(await gate.price('owner', [item])).toMatchObject({ amount: 0 });
      expect(await gate.price('owner', [{ ...item, bytes: 600_000_000_000 }])).toMatchObject({ amount: 120 });
    });
    it('applies the object floor before subtracting the remaining free storage', async () => {
      const { gate } = setup({ usage: 100_000_000_000, freeGigabytes: 300 });
      expect(await gate.price('owner', [item])).toMatchObject({ amount: 0 });
      expect(await gate.price('owner', [{ ...item, count: 1_000_000 }])).toEqual({
        amount: 480,
        currency: 'usd',
        rate: '600',
      });
    });
  });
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
