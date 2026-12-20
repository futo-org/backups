import { jest } from '@jest/globals';
import { createHmac } from 'node:crypto';
import { env } from 'src/env.js';
import {
  ForeignCheckoutError,
  InvalidProviderEventError,
  PaymentDeclinedError,
} from 'src/repositories/billingProvider.repository.js';
import { BillingProviderStripeRepository } from 'src/repositories/billingProviderStripe.repository.js';
import { BillingRoute, BillingStatus } from 'src/schema/enum.js';

const secret = 'whsec_test';
const body = Buffer.from(
  JSON.stringify({
    id: 'evt_1',
    type: 'invoice.paid',
    created: 1_795_000_000,
    data: { object: { object: 'invoice', id: 'in_1', parent: { subscription_details: { subscription: 'sub_1' } } } },
  }),
);
const now = () => Math.floor(Date.now() / 1000);
const sign = (at: number, payload = body, key = secret) =>
  createHmac('sha256', key).update(`${at}.`).update(payload).digest('hex');
const parse = (header: string, payload = body) =>
  new BillingProviderStripeRepository().parseEvent(payload, { 'stripe-signature': header });

const parseObject = (type: string, object: Record<string, unknown>) => {
  const payload = Buffer.from(JSON.stringify({ id: 'evt_1', type, created: 1_795_000_000, data: { object } }));

  return parse(`t=${now()},v1=${sign(now(), payload)}`, payload);
};

describe('parseEvent', () => {
  beforeEach(() => {
    env.STRIPE_SECRET_KEY = 'sk_test_unused';
    env.STRIPE_WEBHOOK_SECRET = secret;
  });

  it('reads a signed invoice event into its subscription and invoice', () => {
    expect(parse(`t=${now()},v1=${sign(now())}`)).toEqual({
      id: 'evt_1',
      type: 'invoice.paid',
      occurredAt: new Date(1_795_000_000_000),
      subscriptionId: 'sub_1',
      invoiceId: 'in_1',
      problem: null,
    });
  });

  it.each([
    ['customer.subscription.updated', { id: 'sub_1' }, 'sub_1', null],
    ['customer.subscription.deleted', { id: 'sub_1' }, 'sub_1', null],
    ['checkout.session.completed', { id: 'cs_1', subscription: 'sub_1' }, 'sub_1', null],
    ['checkout.session.completed', { id: 'cs_1', subscription: { id: 'sub_1' } }, 'sub_1', null],
    ['invoice.deleted', { id: 'in_1', parent: { subscription_details: { subscription: 'sub_1' } } }, 'sub_1', null],
    ['invoice.payment_failed', { id: 'in_1', parent: null }, null, 'in_1'],
    ['payment_intent.payment_failed', { id: 'pi_1' }, null, null],
    ['an.event.added.later', { id: 'x_1' }, null, null],
  ])('reads %s with %j as subscription %s and invoice %s', (type, object, subscriptionId, invoiceId) => {
    expect(parseObject(type, object)).toMatchObject({ subscriptionId, invoiceId, problem: null });
  });

  it('says why Stripe could not finalize an invoice', () => {
    const { problem } = parseObject('invoice.finalization_failed', {
      id: 'in_1',
      parent: null,
      last_finalization_error: { message: 'The customer has no address.' },
    });

    expect(problem).toContain('in_1');
    expect(problem).toContain('The customer has no address.');
  });

  it('accepts any matching signature while the secret is being rolled', () => {
    const header = `t=${now()},v1=${sign(now(), body, 'whsec_old')},v1=${sign(now())}`;

    expect(() => parse(header)).not.toThrow();
  });

  it.each([
    ['a body that was changed', () => [`t=${now()},v1=${sign(now())}`, Buffer.from('{"id":"evt_2"}')] as const],
    ['another secret', () => [`t=${now()},v1=${sign(now(), body, 'whsec_other')}`, body] as const],
    ['a replayed timestamp', () => [`t=${now() - 301},v1=${sign(now() - 301)}`, body] as const],
    ['no signature', () => [`t=${now()}`, body] as const],
    ['a malformed header', () => ['nonsense', body] as const],
  ])('rejects %s', (_, event) => {
    const [header, payload] = event();
    expect(() => parse(header, payload)).toThrow(InvalidProviderEventError);
  });

  it('rejects an event without a signature header', () => {
    expect(() => new BillingProviderStripeRepository().parseEvent(body, {})).toThrow(InvalidProviderEventError);
  });
});

const notFound = Symbol('not found');

const respond = (body: unknown) =>
  jest.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(Response.json(body)));

const respondTo = (bodies: Record<string, unknown>) =>
  jest.spyOn(globalThis, 'fetch').mockImplementation((url) => {
    const body = bodies[new URL(String(url)).pathname];

    return Promise.resolve(
      body === notFound
        ? Response.json({ error: { type: 'invalid_request_error', message: 'No such object' } }, { status: 404 })
        : Response.json(body),
    );
  });

const configuredPrice = { id: 'price_1', currency: 'usd', product: { id: 'prod_backups', unit_label: 'TB-month' } };

const items = (product = 'prod_backups') => ({ data: [{ price: { id: 'price_1', product } }] });

const subscriptionBody = (metadata: Record<string, string>, product = 'prod_backups') => ({
  id: 'sub_1',
  customer: { id: 'cus_1', address: { country: 'GB' }, metadata: { sub: 'sub-1' } },
  status: 'active',
  currency: 'usd',
  start_date: 1_790_000_000,
  cancel_at: null,
  cancel_at_period_end: false,
  ended_at: null,
  metadata,
  items: {
    data: [
      { price: { id: 'price_1', product }, current_period_start: 1_790_000_000, current_period_end: 1_792_000_000 },
    ],
  },
});

const postedPaths = (fetch: ReturnType<typeof respondTo>) =>
  fetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => new URL(String(url)).pathname);

describe(BillingProviderStripeRepository.name, () => {
  beforeEach(() => {
    env.STRIPE_SECRET_KEY = 'sk_test_unused';
    env.STRIPE_PRICE_ID = 'price_1';
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['active', 'cus_owner', 2100, true],
    ['past_due', 'cus_owner', 2100, false],
    ['active', 'cus_other', 2100, false],
    ['active', 'cus_owner', 2020, false],
    ['active', 'cus_owner', null, false],
  ] as const)('checks import payment status %s and card owner %s, expiry %s', async (status, owner, year, expected) => {
    respondTo({
      '/v1/subscriptions/sub_1': {
        status,
        customer: {
          id: 'cus_owner',
          invoice_settings: {
            default_payment_method: year ? { customer: owner, card: { exp_year: year, exp_month: 7 } } : null,
          },
        },
        default_payment_method: null,
      },
    });
    expect(await new BillingProviderStripeRepository().hasImportPayment('cus_owner', 'sub_1')).toBe(expected);
  });

  it("uses the oldest customer tagged with the account's sub, without changing its email", async () => {
    const fetch = respondTo({
      '/v1/customers/search': {
        object: 'search_result',
        data: [
          { id: 'cus_new', created: 2 },
          { id: 'cus_old', created: 1 },
        ],
      },
    });

    await expect(
      new BillingProviderStripeRepository().findOrCreateCustomer({ sub: 'sub-1', email: 'user@example.com' }),
    ).resolves.toBe('cus_old');
    expect(postedPaths(fetch)).toEqual([]);
  });

  it("creates a customer with the account's sub and email when none is tagged", async () => {
    const fetch = respondTo({
      '/v1/customers/search': { object: 'search_result', data: [] },
      '/v1/customers': { id: 'cus_1', created: 1 },
    });

    await expect(
      new BillingProviderStripeRepository().findOrCreateCustomer({ sub: 'sub-1', email: 'user@example.com' }),
    ).resolves.toBe('cus_1');

    const [, init] = fetch.mock.calls.find(([url]) => new URL(String(url)).pathname === '/v1/customers')!;
    expect(new URLSearchParams(String(init?.body)).get('email')).toBe('user@example.com');
  });

  it("takes the billing country from the subscription's own metadata, not the customer's address", async () => {
    respondTo({
      '/v1/prices/price_1': configuredPrice,
      '/v1/subscriptions/sub_1': subscriptionBody({ sub: 'sub-1', billing_country: 'US' }),
    });

    const subscription = await new BillingProviderStripeRepository().getSubscription('sub_1');

    expect(subscription).toMatchObject({ billingCountry: 'US', route: BillingRoute.SelfManaged, sub: 'sub-1' });
  });

  it('treats a subscription without a billing country as sold through Managed Payments', async () => {
    respondTo({ '/v1/prices/price_1': configuredPrice, '/v1/subscriptions/sub_1': subscriptionBody({ sub: 'sub-1' }) });

    const subscription = await new BillingProviderStripeRepository().getSubscription('sub_1');

    expect(subscription).toMatchObject({ billingCountry: null, route: BillingRoute.ProviderMerchant });
  });

  it('treats an active subscription whose card check is unfinished as not yet paid', async () => {
    respondTo({
      '/v1/prices/price_1': configuredPrice,
      '/v1/subscriptions/sub_1': { ...subscriptionBody({ sub: 'sub-1' }), pending_setup_intent: 'seti_1' },
    });

    const subscription = await new BillingProviderStripeRepository().getSubscription('sub_1');

    expect(subscription).toMatchObject({ status: BillingStatus.New });
  });

  it('reports a subscription Stripe no longer has as missing', async () => {
    respondTo({ '/v1/prices/price_1': configuredPrice, '/v1/subscriptions/sub_gone': notFound });

    await expect(new BillingProviderStripeRepository().getSubscription('sub_gone')).resolves.toBeNull();
  });

  it("does not see the customer's subscription to another product", async () => {
    respondTo({
      '/v1/prices/price_1': configuredPrice,
      '/v1/subscriptions/sub_1': subscriptionBody({ sub: 'sub-1' }, 'prod_other'),
    });

    await expect(new BillingProviderStripeRepository().getSubscription('sub_1')).resolves.toBeNull();
  });

  it('closes an open checkout', async () => {
    const fetch = respondTo({ '/v1/checkout/sessions/cs_1/expire': { id: 'cs_1', status: 'expired' } });

    await new BillingProviderStripeRepository().closeCheckout('cs_1');

    expect(postedPaths(fetch)).toEqual(['/v1/checkout/sessions/cs_1/expire']);
  });

  it.each([
    [400, 'is already paid or expired'],
    [404, 'no longer exists'],
  ])('treats a checkout answered with %d as closed, as it %s', async (status) => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(Response.json({ error: { type: 'invalid_request_error', message: 'no' } }, { status })),
      );

    await expect(new BillingProviderStripeRepository().closeCheckout('cs_1')).resolves.toBeUndefined();
  });

  it('does not treat a checkout as closed when Stripe refuses the key', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(Response.json({ error: { type: 'invalid_request_error', message: 'no' } }, { status: 403 })),
      );

    await expect(new BillingProviderStripeRepository().closeCheckout('cs_1')).rejects.toThrow();
  });

  it("reads the card form's country and ZIP code and the card's issuing country", async () => {
    respondTo({
      '/v1/confirmation_tokens/ctoken_1': {
        id: 'ctoken_1',
        payment_method_preview: {
          billing_details: { address: { country: 'US', postal_code: '94105' } },
          card: { country: 'CA' },
        },
      },
    });

    await expect(new BillingProviderStripeRepository().readCard('ctoken_1')).resolves.toEqual({
      billingCountry: 'US',
      billingPostcode: '94105',
      cardCountry: 'CA',
    });
  });

  it('refuses to read anything but a confirmation token', async () => {
    const fetch = respondTo({});

    await expect(new BillingProviderStripeRepository().readCard('pm_1')).rejects.toThrow(ForeignCheckoutError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('subscribes the customer once the card is confirmed', async () => {
    respondTo({
      '/v1/subscriptions': { id: 'sub_new', pending_setup_intent: { id: 'seti_1', status: 'requires_payment_method' } },
      '/v1/setup_intents/seti_1/confirm': { id: 'seti_1', status: 'succeeded' },
    });

    await expect(
      new BillingProviderStripeRepository().pay({
        providerCustomerId: 'cus_1',
        sub: 'sub-1',
        billingCountry: 'US',
        confirmationToken: 'ctoken_1',
      }),
    ).resolves.toEqual({ status: 'active', providerSubscriptionId: 'sub_new' });
  });

  it("passes on a declined card's reason as Stripe words it, and cancels the subscription it made", async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      const path = new URL(String(url)).pathname;
      const bodies: Record<string, [number, unknown]> = {
        '/v1/subscriptions': [
          200,
          { id: 'sub_new', pending_setup_intent: { id: 'seti_1', status: 'requires_payment_method' } },
        ],
        '/v1/setup_intents/seti_1/confirm': [
          402,
          { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } },
        ],
        '/v1/subscriptions/sub_new': [200, { id: 'sub_new', status: 'canceled' }],
      };
      const [status, body] = bodies[path];

      return Promise.resolve(Response.json(body, { status, headers: { 'request-id': 'req_test' } }));
    });

    await expect(
      new BillingProviderStripeRepository().pay({
        providerCustomerId: 'cus_1',
        sub: 'sub-1',
        billingCountry: 'US',
        confirmationToken: 'ctoken_1',
      }),
    ).rejects.toThrow(new PaymentDeclinedError('Your card was declined.'));
    expect(
      fetch.mock.calls.some(
        ([url, init]) => String(url).endsWith('/v1/subscriptions/sub_new') && init?.method === 'DELETE',
      ),
    ).toBe(true);
  });

  it('lists the subscriptions that entitle the customer or wait for a payment, and nothing that has ended', async () => {
    respondTo({
      '/v1/prices/price_1': configuredPrice,
      '/v1/subscriptions': {
        object: 'list',
        data: [
          { id: 'sub_1', status: 'past_due', created: 1_790_000_000, metadata: {}, items: items() },
          {
            id: 'sub_2',
            status: 'incomplete',
            created: 1_790_000_100,
            metadata: { billing_country: 'US', confirmation_token: 'ctoken_1' },
            items: items(),
          },
          { id: 'sub_3', status: 'canceled', created: 1_790_000_200, metadata: {}, items: items() },
          {
            id: 'sub_4',
            status: 'active',
            created: 1_790_000_300,
            metadata: {},
            pending_setup_intent: 'seti_4',
            items: items(),
          },
        ],
      },
    });

    await expect(new BillingProviderStripeRepository().listSubscriptions('cus_1')).resolves.toEqual([
      {
        providerSubscriptionId: 'sub_1',
        state: 'entitling',
        createdAt: new Date(1_790_000_000_000),
        confirmationToken: null,
        billingCountry: null,
      },
      {
        providerSubscriptionId: 'sub_2',
        state: 'incomplete',
        createdAt: new Date(1_790_000_100_000),
        confirmationToken: 'ctoken_1',
        billingCountry: 'US',
      },
      {
        providerSubscriptionId: 'sub_4',
        state: 'incomplete',
        createdAt: new Date(1_790_000_300_000),
        confirmationToken: null,
        billingCountry: null,
      },
    ]);
  });

  it("leaves out the customer's subscriptions to other products, so they never block a checkout", async () => {
    respondTo({
      '/v1/prices/price_1': configuredPrice,
      '/v1/subscriptions': {
        object: 'list',
        data: [
          { id: 'sub_other', status: 'active', created: 1_790_000_000, metadata: {}, items: items('prod_other') },
          {
            id: 'sub_other_pending',
            status: 'incomplete',
            created: 1_790_000_100,
            metadata: { billing_country: 'US' },
            items: items('prod_other'),
          },
        ],
      },
    });

    await expect(new BillingProviderStripeRepository().listSubscriptions('cus_1')).resolves.toEqual([]);
  });

  it('refuses to report usage to a meter that adds reports together, since each report is the period’s total', async () => {
    const fetch = respond({
      id: 'mtr_1',
      recurring: { meter: 'mtr_1' },
      product: { unit_label: 'TB-month' },
      event_name: 'backup_storage',
      default_aggregation: { formula: 'sum' },
    });

    await expect(
      new BillingProviderStripeRepository().reportUsage({
        providerCustomerId: 'cus_1',
        key: 'sub:2026-11-29',
        megabyteMonths: 100,
        timestamp: new Date(1_795_000_000_000),
      }),
    ).rejects.toThrow('usage reports need "last"');
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain('/v1/billing/meter_events');
  });

  it('takes a statement’s period and megabyte-months from the subscription’s line, whatever price it was on', async () => {
    respond({
      id: 'in_1',
      status: 'paid',
      period_start: 1_792_000_000,
      period_end: 1_792_000_000,
      subtotal: 63,
      total: 63,
      currency: 'usd',
      invoice_pdf: null,
      status_transitions: { paid_at: 1_792_100_000 },
      lines: {
        data: [
          {
            period: { start: 1_789_000_000, end: 1_792_000_000 },
            quantity: 1,
            quantity_decimal: '1.015837669373',
            pricing: { price_details: { price: 'price_replaced' } },
            parent: { type: 'subscription_item_details' },
          },
        ],
      },
      parent: { subscription_details: { subscription: 'sub_1' } },
    });

    const invoice = await new BillingProviderStripeRepository().getInvoice('in_1');

    expect(invoice).toMatchObject({
      periodStart: new Date(1_789_000_000_000),
      periodEnd: new Date(1_792_000_000_000),
      megabyteMonths: 1_015_838,
      paidAt: new Date(1_792_100_000_000),
    });
  });

  it('asks for a final invoice when cancelling at once, so unbilled usage is charged', async () => {
    const fetch = respondTo({ '/v1/subscriptions/sub_1': subscriptionBody({ sub: 'sub-1' }) });

    await new BillingProviderStripeRepository().cancelNowAndInvoice('sub_1');

    const [url, init] = fetch.mock.calls.find(([url]) => new URL(String(url)).pathname === '/v1/subscriptions/sub_1')!;
    const params = new URLSearchParams(init?.body ? String(init.body) : new URL(String(url)).search);
    expect(init?.method).toBe('DELETE');
    expect(params.get('invoice_now')).toBe('true');
  });

  it('reports megabyte-months as terabyte-months', async () => {
    const fetch = respond({
      id: 'mtr_1',
      recurring: { meter: 'mtr_1' },
      product: { unit_label: 'TB-month' },
      event_name: 'backup_storage',
      default_aggregation: { formula: 'last' },
    });

    await new BillingProviderStripeRepository().reportUsage({
      providerCustomerId: 'cus_1',
      key: 'sub:2026-11-29',
      megabyteMonths: 1_065_183,
      timestamp: new Date(1_795_000_000_000),
    });

    const report = fetch.mock.calls.find(([url]) => new URL(String(url)).pathname === '/v1/billing/meter_events');
    expect(new URLSearchParams(String(report?.[1]?.body)).get('payload[value]')).toBe('1.065183000000');
  });

  it('refuses a price that is not per terabyte-month', async () => {
    respond({ id: 'price_1', recurring: { meter: 'mtr_1' }, product: { unit_label: 'MB-month' } });

    await expect(
      new BillingProviderStripeRepository().reportUsage({
        providerCustomerId: 'cus_1',
        key: 'sub:2026-11-29',
        megabyteMonths: 100,
        timestamp: new Date(1_795_000_000_000),
      }),
    ).rejects.toThrow('is not per TB-month');
    await expect(new BillingProviderStripeRepository().getPrice('price_1')).rejects.toThrow('is not per TB-month');
  });

  it('turns the price of a terabyte-month into the price of a megabyte-month', async () => {
    respond({ id: 'price_1', currency: 'usd', unit_amount_decimal: '1337', product: { unit_label: 'TB-month' } });

    const { unitAmountDecimal } = await new BillingProviderStripeRepository().getPrice('price_1');

    expect(Math.round(Number(unitAmountDecimal) * 1_000_000)).toBe(1337);
  });

  it('reads the price new subscriptions pay from Stripe on every call, so a change shows straight away', async () => {
    const price = {
      id: 'price_1',
      currency: 'usd',
      unit_amount_decimal: '1337.5',
      product: { unit_label: 'TB-month' },
    };
    const fetch = respond(price);
    const repository = new BillingProviderStripeRepository();

    await expect(repository.getCurrentPrice()).resolves.toEqual({ perTerabyteMonth: '1337.5', currency: 'usd' });
    fetch.mockImplementation(() => Promise.resolve(Response.json({ ...price, unit_amount_decimal: '1500' })));

    await expect(repository.getCurrentPrice()).resolves.toEqual({ perTerabyteMonth: '1500', currency: 'usd' });
    expect(new URL(String(fetch.mock.calls[0][0])).pathname).toBe('/v1/prices/price_1');
  });

  it('reads the price a subscription is on, not the one new subscriptions pay', async () => {
    const fetch = respond({
      id: 'price_old',
      currency: 'eur',
      unit_amount_decimal: '999',
      product: { unit_label: 'TB-month' },
    });

    await expect(new BillingProviderStripeRepository().getCurrentPrice('price_old')).resolves.toEqual({
      perTerabyteMonth: '999',
      currency: 'eur',
    });
    expect(new URL(String(fetch.mock.calls[0][0])).pathname).toBe('/v1/prices/price_old');
  });

  it("reads what is owed on the subscription's open invoice, the card it tried and why it failed", async () => {
    respondTo({
      '/v1/invoices': {
        object: 'list',
        data: [
          { id: 'in_1', amount_remaining: 1528, currency: 'usd', hosted_invoice_url: 'https://invoice.stripe.com/i/1' },
        ],
      },
      '/v1/invoice_payments': {
        object: 'list',
        data: [
          {
            payment: {
              type: 'payment_intent',
              payment_intent: {
                status: 'requires_payment_method',
                last_payment_error: {
                  code: 'expired_card',
                  message: 'Your card has expired.',
                  payment_method: { card: { brand: 'visa', last4: '4242' } },
                },
              },
            },
          },
        ],
      },
    });

    await expect(new BillingProviderStripeRepository().getPaymentFailure('sub_1')).resolves.toEqual({
      amountDue: 1528,
      currency: 'usd',
      paymentUrl: 'https://invoice.stripe.com/i/1',
      card: { brand: 'visa', last4: '4242' },
      reason: 'Your card has expired.',
      needsAuthentication: false,
    });
  });

  it('says when the bank wants the customer to authenticate the payment', async () => {
    respondTo({
      '/v1/invoices': { object: 'list', data: [{ id: 'in_1', amount_remaining: 1528, currency: 'usd' }] },
      '/v1/invoice_payments': {
        object: 'list',
        data: [
          {
            payment: {
              type: 'payment_intent',
              payment_intent: { status: 'requires_action', last_payment_error: null },
            },
          },
        ],
      },
    });

    await expect(new BillingProviderStripeRepository().getPaymentFailure('sub_1')).resolves.toMatchObject({
      paymentUrl: null,
      card: null,
      reason: null,
      needsAuthentication: true,
    });
  });

  it('reports no payment failure without an open invoice', async () => {
    respondTo({ '/v1/invoices': { object: 'list', data: [] } });

    await expect(new BillingProviderStripeRepository().getPaymentFailure('sub_1')).resolves.toBeNull();
  });
});
