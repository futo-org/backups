import { BillingInactiveReason, BillingStatus } from 'src/schema/enum.js';
import { checkoutSessionParams, createIdempotencyKey, toBillingStatus } from 'src/utils/stripe.js';

describe('toBillingStatus', () => {
  it.each([
    ['incomplete', BillingStatus.New, null, false],
    ['incomplete_expired', BillingStatus.Inactive, BillingInactiveReason.Cancelled, false],
    ['trialing', BillingStatus.Active, null, false],
    ['active', BillingStatus.Active, null, false],
    ['past_due', BillingStatus.Active, null, true],
    ['unpaid', BillingStatus.Inactive, BillingInactiveReason.PaymentFailed, true],
    ['paused', BillingStatus.Inactive, BillingInactiveReason.PaymentFailed, false],
    ['canceled', BillingStatus.Inactive, BillingInactiveReason.Cancelled, false],
  ])('maps %s to %s', (stripeStatus, status, inactiveReason, paymentFailing) => {
    expect(toBillingStatus(stripeStatus)).toEqual({ status, inactiveReason, paymentFailing });
  });

  it('refuses a status it does not know', () => {
    expect(() => toBillingStatus('mystery')).toThrow('Unknown Stripe subscription status "mystery"');
  });
});

describe('createIdempotencyKey', () => {
  it('gives retries a stable, bounded key without exposing the identifier', () => {
    const identifier = 'ctoken_'.repeat(100);
    const key = createIdempotencyKey('pay', identifier);

    expect(key).toMatch(/^pay-[a-f0-9]{64}$/);
    expect(createIdempotencyKey('pay', identifier)).toBe(key);
  });

  it('gives different actions and identifiers distinct keys', () => {
    const key = createIdempotencyKey('pay', 'ctoken_one');

    expect(createIdempotencyKey('confirm', 'ctoken_one')).not.toBe(key);
    expect(createIdempotencyKey('pay', 'ctoken_two')).not.toBe(key);
  });
});

describe('checkoutSessionParams', () => {
  const request = {
    providerCustomerId: 'cus_1',
    sub: 'sub-1',
    country: 'GB',
    returnUrl: 'https://backups.example/dashboard/billing',
  };

  it('returns from Managed Payments with its session id, and to the chosen country when cancelled', () => {
    expect(checkoutSessionParams(request, 'price_1')).toMatchObject({
      ui_mode: 'hosted_page',
      managed_payments: { enabled: true },
      line_items: [{ price: 'price_1' }],
      success_url: 'https://backups.example/dashboard/billing?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'https://backups.example/dashboard/billing?country=GB',
    });
  });

  it("tags the session and its subscription with the account's sub", () => {
    expect(checkoutSessionParams(request, 'price_1')).toMatchObject({
      client_reference_id: 'sub-1',
      metadata: { sub: 'sub-1' },
      subscription_data: { metadata: { sub: 'sub-1' } },
    });
  });

  it.each([
    'adaptive_pricing',
    'automatic_tax',
    'tax_id_collection',
    'payment_method_configuration',
    'payment_method_types',
    'customer_update',
    'shipping_address_collection',
    'invoice_creation',
    'return_url',
  ])('sends no %s, which Managed Payments forbids', (parameter) => {
    expect(checkoutSessionParams(request, 'price_1')).not.toHaveProperty(parameter);
  });
});
