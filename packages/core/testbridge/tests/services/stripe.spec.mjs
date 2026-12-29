import { jest } from '@jest/globals';
import { env } from '@oracle/env.ts';
import { BillingProviderStripeRepository as Original } from '@oracle/repositories/billingProviderStripe.repository.ts';
import { BillingProviderStripeRepository as Ported } from 'src/repositories/billingProviderStripe.repository.js';
import Stripe from 'stripe';
import { captureFetch, headerOf, startCapture } from '../../js/capture.mjs';
import { hurryTimeouts, stopDate } from '../../js/clock.mjs';
import { settle } from '../../js/outcome.mjs';
import { randomSource } from '../../js/random.mjs';

const NOW = Date.UTC(2026, 11, 3, 4, 5, 6, 700);
const PRICE = 'price_x';

let capture;
let outside;

beforeAll(async () => {
  stopDate(NOW);
  capture = await startCapture();
  outside = captureFetch(capture);
  // The SDK names the coding agent that runs the tests.
  Stripe.AI_AGENT = '';
  delete Stripe.USER_AGENT.ai_agent;
  Object.assign(env, {
    STRIPE_PRICE_ID: PRICE,
    STRIPE_SECRET_KEY: 'sk_test_bridge',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_bridge',
    STRIPE_WEBHOOK_SECRET: 'whsec_test',
  });
});

afterAll(async () => {
  outside.restore();
  await capture.close();
  jest.useRealTimers();
});

const RUNTIME_FIELDS = ['lang_version', 'platform', 'telemetry_id'];

const comparable = (request) => ({
  ...request,
  headers: request.headers.map(([name, value]) => {
    const key = name.toLowerCase();
    if (key === 'x-stripe-client-user-agent') {
      const agent = Object.entries(JSON.parse(value)).filter(([field]) => !RUNTIME_FIELDS.includes(field));
      return [name, agent];
    }
    if (key === 'x-stripe-client-telemetry') {
      return [name, value.replace(/"request_duration_ms":\d+/, '"request_duration_ms":0')];
    }
    return [name, value.replace(/^(stripe-node-retry-)[\da-f-]{36}$/, '$1uuid')];
  }),
});

// Rust keeps the error behind a failed request as a plain object with the same messages.
const messages = (error) => {
  const { cause, code, exception } = error?.own ?? error ?? {};
  return error && { message: error.message, code, cause: messages(cause), exception: messages(exception) };
};

const withoutInnerErrors = ({ thrown, returned }) => {
  if (!thrown) {
    return { returned };
  }
  const { detail, raw, ...own } = thrown.own;
  const inner =
    raw?.detail || raw?.exception ? { detail: messages(raw.detail), exception: messages(raw.exception) } : {};
  return { thrown: { ...thrown, own: { ...own, detail: messages(detail), raw: raw && { ...raw, ...inner } } } };
};

const observe = async (Repository, respond, run) => {
  capture.requests.length = 0;
  outside.intended.length = 0;
  capture.respond = respond();
  const outcome = await settle(() => run(new Repository()));
  return {
    outcome: withoutInnerErrors(outcome),
    requests: capture.requests.map((request) => comparable(request)),
    urls: [...outside.intended],
  };
};

const compare = async (respond, run) => {
  const expected = await observe(Original, respond, run);
  const actual = await observe(Ported, respond, run);
  expect(actual).toStrictEqual(expected);
  return expected;
};

const list = (data, more = false, url = '/v1/x') => ({ object: 'list', data, has_more: more, url });

const objects = ({ pick }) => {
  const price = {
    id: PRICE,
    unit_amount_decimal: pick([undefined, null, '700', '0.5', '33.3', '1234567']),
    unit_amount: pick([undefined, null, 0, 700]),
    currency: 'usd',
    product: { id: 'prod_1', unit_label: pick(['TB-month', 'TB-month', 'TB-month', 'TB-month', null, 'GB']) },
    recurring: pick([undefined, null, { meter: null }, { meter: 'mtr_1' }, { meter: 'mtr_1' }, { meter: 'mtr_1' }]),
  };
  const setupIntent = () => ({
    id: 'seti_1',
    status: pick(['succeeded', 'succeeded', 'processing', 'requires_action', 'requires_payment_method', 'canceled']),
    client_secret: pick([null, 'secret', 'secret', undefined]),
    payment_method: pick([null, 'pm_1', 'pm_1', { id: 'pm_2' }]),
    customer: pick([null, 'cus_1', { id: 'cus_1' }]),
    metadata: pick([undefined, null, {}, { subscription: '' }, { subscription: 'sub_1' }]),
    last_setup_error: pick([undefined, null, {}, { message: '' }, { message: 'Insufficient \u{1F4B8}' }]),
  });
  const metadata = () =>
    pick([
      {},
      { billing_country: '', confirmation_token: '' },
      { billing_country: 'US', confirmation_token: 'ctoken_1', sub: 'user_1' },
      { sub: '' },
    ]);
  const subscription = () => ({
    id: pick(['sub_1', 'sub_2']),
    status: pick(['active', 'active', 'trialing', 'past_due', 'incomplete', 'canceled', 'unpaid', 'paused', 'new']),
    created: pick([1, 1_796_126_400]),
    start_date: pick([1, 1_796_126_400]),
    metadata: metadata(),
    currency: 'eur',
    customer: { id: 'cus_1', metadata: pick([undefined, {}, { sub: 'user_2' }]) },
    items: {
      data: Array.from({ length: pick([1, 1, 2]) }, () => ({
        price: { id: PRICE, product: pick(['prod_1', 'prod_1', { id: 'prod_1' }, 'prod_2']) },
        current_period_start: pick([0, 1_796_126_400]),
        current_period_end: 1_798_804_800,
      })),
    },
    cancel_at: pick([null, 0, 1_798_804_800]),
    cancel_at_period_end: pick([true, false]),
    ended_at: pick([null, 0, 1_798_804_801]),
    pending_setup_intent: pick([null, null, setupIntent()]),
  });
  const line = () => ({
    parent: pick([null, undefined, { type: 'invoice_item_details' }, { type: 'subscription_item_details' }]),
    period: { start: 1_796_126_400, end: 1_798_804_800 },
    quantity_decimal: pick([undefined, null, '0.125952', '1.0000005', '12']),
    quantity: pick([undefined, null, 0, 3]),
  });
  const invoice = (id = 'in_1') => ({
    id,
    lines: { data: Array.from({ length: pick([0, 1, 2]) }, line) },
    parent: pick([
      undefined,
      null,
      { subscription_details: null },
      { subscription_details: { subscription: 'sub_1' } },
    ]),
    status: pick([null, 'open', 'paid', 'draft']),
    period_start: 1,
    period_end: 2,
    subtotal: 100,
    total: 119,
    total_taxes: pick([undefined, null, [], [{ amount: 19 }, { amount: 0.5 }]]),
    currency: 'usd',
    invoice_pdf: pick([undefined, null, 'https://pdf']),
    status_transitions: { paid_at: pick([null, undefined, 0, 1_796_126_401]) },
    amount_remaining: pick([0, 119]),
    hosted_invoice_url: pick([undefined, null, 'https://hosted']),
  });
  const payment = () => ({
    payment: pick([
      { payment_intent: 'pi_1' },
      { payment_intent: null },
      {
        payment_intent: {
          status: pick(['requires_action', 'succeeded']),
          last_payment_error: pick([
            null,
            undefined,
            { message: 'Declined', code: 'card_declined' },
            { code: 'authentication_required', payment_method: { card: { brand: 'visa', last4: '4242' } } },
            { message: '', payment_method: { card: null } },
          ]),
        },
      },
    ]),
  });
  return { price, setupIntent, metadata, subscription, invoice, payment };
};

const failures = [
  [402, { type: 'card_error', message: 'Your card was declined.', code: 'card_declined', decline_code: 'generic' }],
  [402, { type: 'card_error', code: 'card_declined' }],
  [404, { type: 'invalid_request_error', message: 'No such thing', code: 'resource_missing', param: 'id' }],
  [400, { type: 'invalid_request_error', message: 'An event already exists with identifier k', doc_url: 'https://d' }],
  [401, { type: 'invalid_request_error', message: 'Invalid API Key' }],
  [403, { type: 'invalid_request_error', message: 'No permission' }],
  [409, { type: 'idempotency_error', message: 'Keys for idempotent requests' }],
  [429, { type: 'invalid_request_error', message: 'Slow down', code: 'rate_limit' }],
  [500, { type: 'api_error', message: 'Oops' }],
  [400, 'a string'],
];

const failure = ([status, error]) => ({
  status,
  headers: { 'request-id': 'req_9', 'stripe-should-retry': 'false' },
  body: { error },
});

const stripeApi = (random, failureChance) => (request) => {
  const { pick, next } = random;
  if (next() < failureChance) {
    return failure(pick(failures));
  }
  const { price, setupIntent, subscription, invoice, payment } = objects(random);
  const { pathname, searchParams } = new URL(request.url, 'http://stripe');
  const answers = [
    [/^\/v1\/prices\//, () => price],
    [
      /^\/v1\/billing\/meters\//,
      () => ({
        id: 'mtr_1',
        event_name: 'ev',
        default_aggregation: { formula: pick(['last', 'last', 'last', 'sum']) },
      }),
    ],
    [
      /^\/v1\/customers\/search$/,
      () => ({
        object: 'search_result',
        data: random.list(3, (index) => ({ id: `cus_${index}`, created: pick([1, 2, 3]) })),
        has_more: false,
      }),
    ],
    [
      /^\/v1\/invoices$/,
      () => {
        const isLast = searchParams.has('starting_after') || next() < 0.5;
        return list(
          random.list(2, (index) => invoice(`in_${isLast ? 'b' : 'a'}${index}`)),
          !isLast,
          '/v1/invoices',
        );
      },
    ],
    [/^\/v1\/invoices\//, () => invoice()],
    [/^\/v1\/invoice_payments$/, () => list(random.list(1, payment))],
    [
      /^\/v1\/subscriptions/,
      () =>
        request.method === 'GET' && pathname === '/v1/subscriptions'
          ? list(random.list(3, subscription))
          : subscription(),
    ],
    [
      /^\/v1\/checkout\/sessions$/,
      () => ({ id: 'cs_1', url: pick([null, 'https://pay', 'https://pay']), expires_at: 1_796_130_000 }),
    ],
    [/^\/v1\/setup_intents/, setupIntent],
    [
      /^\/v1\/confirmation_tokens\//,
      () => ({
        payment_method_preview: pick([
          null,
          undefined,
          { billing_details: { address: null } },
          { billing_details: { address: { country: '', postal_code: '' } }, card: { country: null } },
          { billing_details: { address: { country: 'US', postal_code: '10115' } }, card: { country: 'DE' } },
        ]),
      }),
    ],
    [/./, () => ({ id: 'cus_9', client_secret: 'cs', url: 'https://portal' })],
  ];
  const body = answers.find(([path]) => path.test(pathname))[1]();
  return { headers: { 'request-id': `req_${request.method}` }, body };
};

const TOKENS = ['ctoken_1', 'ctoken_é', 'ctoken_1', 'tok_1'];
const target = { providerCustomerId: 'cus_1', providerSubscriptionId: 'sub_1' };
const DATES = [new Date(0), new Date(NOW), new Date(1_796_126_400_999)];

const scenarios = {
  isEnabled: () => (stripe) => stripe.isEnabled(),
  findOrCreateCustomer:
    ({ pick }) =>
    (stripe) =>
      stripe.findOrCreateCustomer({
        sub: pick(['user_1', String.raw`a'b\c é`, '&=+ %']),
        email: pick(['x+1@y.z', 'ü@example.com']),
      }),
  startCheckout:
    ({ pick }) =>
    (stripe) =>
      stripe.startCheckout({
        providerCustomerId: 'cus_1',
        sub: pick(['user_1', 'a&b=c']),
        country: pick(['DE', 'US']),
        returnUrl: 'http://localhost:36033/dashboard/billing',
      }),
  closeCheckout: () => (stripe) => stripe.closeCheckout('cs_1'),
  startPayment: () => (stripe) => stripe.startPayment('cus_1'),
  listSubscriptions: () => (stripe) => stripe.listSubscriptions('cus_1'),
  readCard:
    ({ pick }) =>
    (stripe) =>
      stripe.readCard(pick(TOKENS)),
  pay:
    ({ pick }) =>
    (stripe) =>
      stripe.pay({ providerCustomerId: 'cus_1', sub: 'user_1', billingCountry: 'US', confirmationToken: pick(TOKENS) }),
  finishPayment: () => (stripe) => stripe.finishPayment('sub_1'),
  createManagementUrl: () => (stripe) => stripe.createManagementUrl('cus_1', 'https://r/?a=b c&d=é'),
  replacePaymentMethod: () => (stripe) => stripe.replacePaymentMethod({ confirmationToken: 'ctoken_1', ...target }),
  getCardSetup: () => (stripe) => stripe.getCardSetup('seti_1'),
  finishPaymentMethod: () => (stripe) => stripe.finishPaymentMethod('seti_1', target),
  payOpenInvoices: () => (stripe) => stripe.payOpenInvoices('sub_1'),
  getPrice:
    ({ pick }) =>
    (stripe) =>
      stripe.getPrice(pick([PRICE, 'price/ü ?'])),
  getCurrentPrice:
    ({ pick }) =>
    (stripe) =>
      stripe.getCurrentPrice(...pick([[], [undefined], ['price_y']])),
  reportUsage:
    ({ pick }) =>
    (stripe) =>
      stripe.reportUsage({
        providerCustomerId: 'cus_1',
        key: 'k:2026-12-01',
        megabyteMonths: pick([0, 1, 125_952, 999_999_999_999]),
        timestamp: pick(DATES),
      }),
  getSubscription: () => (stripe) => stripe.getSubscription('sub_1'),
  getInvoice:
    ({ pick }) =>
    (stripe) =>
      stripe.getInvoice(pick(['in_1', 'in_1/../x y'])),
  getRecentInvoices:
    ({ pick }) =>
    (stripe) =>
      stripe.getRecentInvoices('sub_1', pick(DATES)),
  getPaymentFailure: () => (stripe) => stripe.getPaymentFailure('sub_1'),
  cancel: () => (stripe) => stripe.cancel('sub_1'),
  cancelNow: () => (stripe) => stripe.cancelNow('sub_1'),
  cancelNowAndInvoice: () => (stripe) => stripe.cancelNowAndInvoice('sub_1'),
  reactivate: () => (stripe) => stripe.reactivate('sub_1'),
  resendStatement: () => (stripe) => stripe.resendStatement('in_1'),
  getCustomerDashboardUrl:
    ({ pick }) =>
    (stripe) =>
      stripe.getCustomerDashboardUrl(pick(['cus_1', 'cus/ü?'])),
};

const ROUNDS = 150;

describe('Stripe requests, results and errors', () => {
  it('has a scenario for every method', () => {
    expect(Ported).not.toBe(Original);
    const methods = Object.getOwnPropertyNames(Ported.prototype).filter((name) => name !== 'constructor');
    expect([...Object.keys(scenarios), 'name', 'parseEvent', 'usageLimits'].sort()).toEqual(methods.sort());
    expect(new Ported().name).toBe(new Original().name);
    expect(new Ported().usageLimits).toStrictEqual(new Original().usageLimits);
  });

  it.each(Object.entries(scenarios))('%s', async (_, scenario) => {
    const outcomes = new Set();
    for (let seed = 0; seed < ROUNDS; seed++) {
      const failureChance = seed % 3 === 0 ? 0.3 : 0;
      try {
        const { outcome } = await compare(
          () => stripeApi(randomSource(seed), failureChance),
          (stripe) => scenario(randomSource(seed))(stripe),
        );
        outcomes.add(Object.keys(outcome)[0]);
      } catch (error) {
        error.message = `seed ${seed}: ${error.message}`;
        throw error;
      }
    }
    expect(outcomes).toContain('returned');
  });

  it('shares and forgets the configured price and the meter like the original', async () => {
    const usage = { providerCustomerId: 'cus_1', key: 'k', megabyteMonths: 1, timestamp: new Date(NOW) };
    for (let seed = 0; seed < 60; seed++) {
      await compare(
        () => stripeApi(randomSource(seed), 0.2),
        async (stripe) => [
          await settle(() => stripe.reportUsage(usage)),
          await settle(() => stripe.getSubscription('sub_1')),
          await settle(() => stripe.listSubscriptions('cus_1')),
          await settle(() => stripe.reportUsage(usage)),
          await settle(() => stripe.getSubscription('sub_1')),
        ],
      );
    }
  });
});

describe('Stripe retries', () => {
  const answers = {
    'a rate limit': [{ status: 429, body: { error: { type: 'rate', message: 'rl' } } }],
    'a conflict': [{ status: 409, body: { error: { type: 'x', message: 'conflict' } } }],
    'a server error': [{ status: 500, body: { error: { type: 'api_error', message: 'oops' } } }],
    'a retry the server asks for': [
      { status: 400, headers: { 'stripe-should-retry': 'true' }, body: { error: { message: 'again' } } },
    ],
    'a dropped connection': ['drop'],
    'an answer that is not JSON': [{ body: '<html>' }],
    'an error page': [{ status: 503, body: '<html>' }],
    'an empty answer': [{ body: '' }],
    'a server error that breaks off': [{ status: 500, ending: 'broken' }, { body: { id: 'in_1' } }],
    'server errors that break off': [{ status: 500, headers: { 'request-id': 'req_1' }, ending: 'broken' }],
    'an answer that breaks off': [{ headers: { 'request-id': 'req_1' }, body: { id: 'in_1' }, ending: 'broken' }],
    'a refusal that breaks off': [{ status: 400, body: { error: { message: 'no' } }, ending: 'broken' }],
    'an unwanted retry that breaks off': [
      { status: 500, headers: { 'stripe-should-retry': 'false', 'request-id': 'req_1' }, ending: 'broken' },
    ],
    'an error that is a number': [{ status: 400, body: { error: 5 } }],
    'an error that is true': [{ status: 400, body: { error: true } }],
    'an error that is text': [{ status: 400, body: { error: 'invalid_grant', error_description: 'é' } }],
    'an error that is empty': [{ status: 400, body: { error: '' } }],
    'an error with repeated headers': [
      {
        status: 402,
        headers: { 'x-a': ['1', '2'], 'set-cookie': ['a=1', 'b=2'] },
        body: { error: { type: 'card_error' } },
      },
    ],
    'no answer at all': ['silence'],
    'an answer that stalls': [{ headers: { 'request-id': 'req_1' }, ending: 'stalled' }],
    'a server error that stalls': [{ status: 503, ending: 'stalled' }, { body: { id: 'in_1' } }],
    'server errors that stall': [{ status: 503, headers: { 'request-id': 'req_1' }, ending: 'stalled' }],
    'a body that is null': [{ body: 'null' }],
    'a retry that works': [{ status: 500, body: {} }, { body: { id: 'in_1' } }],
  };

  let restoreTimeouts;
  beforeAll(() => (restoreTimeouts = hurryTimeouts()));
  afterAll(() => restoreTimeouts());

  it.each(Object.entries(answers))(
    '%s',
    async (_, sequence) => {
      const respond = () => (request, index) => sequence[Math.min(index, sequence.length - 1)];
      await compare(respond, (stripe) => stripe.resendStatement('in_1'));
      await compare(respond, (stripe) => stripe.getInvoice('in_1'));
    },
    60_000,
  );
});

describe('Stripe webhooks', () => {
  const now = Math.floor(NOW / 1000);
  const { webhooks } = new Stripe('sk_test_x');
  const event = (type, object) => JSON.stringify({ id: 'evt_1', type, created: 1_796_126_400, data: { object } });
  const sign = (payload, timestamp = now) =>
    webhooks.generateTestHeaderString({ payload, secret: env.STRIPE_WEBHOOK_SECRET, timestamp });

  const parent = { subscription_details: { subscription: 'sub_1' } };
  const events = [
    ['customer.subscription.created', { id: 'sub_1' }],
    ['customer.subscription.updated', { id: 'sub_1' }],
    ['customer.subscription.deleted', { id: 'sub_1' }],
    ['checkout.session.completed', { subscription: 'sub_1' }],
    ['checkout.session.completed', { subscription: { id: 'sub_1' } }],
    ['checkout.session.completed', { subscription: null }],
    ...['created', 'updated', 'finalized', 'paid', 'payment_failed', 'payment_action_required'].map((name) => [
      `invoice.${name}`,
      { id: 'in_1', parent },
    ]),
    ['invoice.marked_uncollectible', { id: 'in_1', parent: null }],
    ['invoice.voided', { id: 'in_1' }],
    ['invoice.finalization_failed', { id: 'in_1', parent, last_finalization_error: { message: 'tax é' } }],
    ['invoice.finalization_failed', { id: 'in_1', parent, last_finalization_error: {} }],
    ['invoice.deleted', { id: 'in_1', parent }],
    ['charge.refunded', { id: 'ch_1' }],
  ];

  const parse = (payload, header) => (stripe) =>
    stripe.parseEvent(Buffer.from(payload), { 'stripe-signature': header });

  it.each(events)('%s %j', async (type, object) => {
    const payload = event(type, object);
    const { outcome } = await compare(() => () => ({}), parse(payload, sign(payload)));
    expect(outcome.returned).toMatchObject({ id: 'evt_1', type });
  });

  const payload = event('invoice.paid', { id: 'in_1', parent });
  const headers = {
    'the oldest accepted time': () => sign(payload, now - 300),
    'an old time': () => sign(payload, now - 301),
    'a future time': () => sign(payload, now + 9999),
    'a wrong signature': () => `t=${now},v1=00`,
    'no scheme': () => 'zz',
    'no v1': () => `t=${now}`,
    'an empty header': () => '',
    'no header': () => undefined,
    'a repeated header': () => [sign(payload), sign(payload)],
    'a second signature': () => sign(payload).replace('v1=', 'v1=00,v1='),
    'a time that is not a number': () => sign(payload).replace(/t=\d+/, 't=abc'),
    'a trailing space': () => `${sign(payload)} `,
    'a missing time': () => sign(payload).replace(/t=\d+,/, ''),
  };

  it.each(Object.entries(headers))('%s', async (_, header) => {
    await compare(() => () => ({}), parse(payload, header()));
  });

  it.each(['', '{', 'null', '{"object":"v2.core.event","id":"evt_1"}'])('the signed body %j', async (body) => {
    await compare(() => () => ({}), parse(body, sign(body)));
  });

  it('a body changed after signing', async () => {
    await compare(() => () => ({}), parse(`${payload} `, sign(payload)));
    await compare(() => () => ({}), parse(` ${payload}`, sign(` ${payload}`)));
  });
});

it('keeps the headers of a request', async () => {
  const { requests } = await compare(
    () => () => ({ body: { id: 'cus_1' } }),
    (stripe) => stripe.cancelNow('sub_1'),
  );
  expect(headerOf(requests[0], 'authorization')).toMatch(/^Bearer /);
});

describe('Stripe decimals', () => {
  it('reads random decimal strings alike', async () => {
    const outcomes = new Set();
    for (let seed = 0; seed < 5000; seed++) {
      const { next, pick, list } = randomSource(seed);
      const digits = () => list(pick([2, 8, 40]), () => pick(['0', '0', '1', '5', '9'])).join('');
      const text =
        pick(['', '', '', '-', '+', ' ']) +
        digits() +
        pick(['', '.']) +
        digits() +
        pick(['', '', 'e', 'E+', 'e-']) +
        pick(['', digits().slice(0, 3), String(20 + Math.floor(next() * 15))]) +
        pick(['', '', '', ' ', 'x']);
      const respond = () => () => ({
        body: { id: PRICE, unit_amount_decimal: text, currency: 'usd', product: { unit_label: 'TB-month' } },
      });
      try {
        const { outcome } = await compare(respond, (stripe) => stripe.getCurrentPrice(PRICE));
        outcomes.add(Object.keys(outcome)[0]);
      } catch (error) {
        error.message = `${text}: ${error.message}`;
        throw error;
      }
    }
    expect([...outcomes].sort()).toEqual(['returned', 'thrown']);
  }, 120_000);
});
