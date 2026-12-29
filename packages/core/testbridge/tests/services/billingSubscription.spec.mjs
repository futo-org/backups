import { env } from '@oracle/env.ts';
import { InvalidProviderEventError } from '@oracle/repositories/billingProvider.repository.ts';
import { BillingSubscriptionService as Original } from '@oracle/services/billingSubscription.service.ts';
import { BillingSubscriptionService as Ported } from 'src/services/billingSubscription.service.js';
import { billingRows, REASONS, STATUSES } from '../../js/billing.mjs';
import { compareServices, NOW, sync } from '../../js/services.mjs';

const FAILURES = [
  new Error('unreachable'),
  new TypeError(''),
  Object.assign(new Error('duplicate key'), { code: '23505' }),
  Object.assign(new Error('numeric code'), { code: 23_505 }),
  Object.assign(new Error('foreign key'), { code: '23503' }),
  new InvalidProviderEventError('out of place'),
];

const scenario = (random, { mock }) => {
  const { next, pick, list } = random;
  const { at, integer, maybe, megabyteMonths, recent, settings, subscription } = billingRows(random);
  const name = pick(['stripe', 'stripe', 'fake']);
  const failing = next() < 0.4;
  const isEnabled = next() < 0.95;
  const unlinked = next() < 0.3;
  const existing = maybe(0.7, () => subscription({ inactiveReason: failing ? 'payment_failed' : null }));
  const soon = [999, 1000, 1001].map((wait) => new Date(NOW + wait));
  const saved = (state) => ({ ...subscription(), ...state });

  const remote = (id) => ({
    providerSubscriptionId: id,
    providerPriceId: 'price_2',
    providerCustomerId: 'cus_1',
    sub: pick([null, '', 'sub', 'sub']),
    route: pick(['provider_merchant', 'self_managed']),
    status: pick(STATUSES),
    inactiveReason: pick(REASONS),
    paymentFailing: failing,
    currency: 'eur',
    startedAt: recent(60),
    currentPeriodStart: recent(30),
    currentPeriodEnd: at(integer(30)),
    cancelAt: pick([null, at(3)]),
    endedAt: pick([null, recent(3)]),
    billingCountry: pick([null, '', 'US', 'FR', 'RU']),
  });
  const invoice = (id) => ({
    providerInvoiceId: id,
    providerSubscriptionId: pick([null, '', 'sub_1', 'sub_1', 'sub_1']),
    status: pick(['draft', 'draft', 'open', 'paid']),
    periodStart: at(-30),
    periodEnd: at(pick([-10, 0, 5])),
    megabyteMonths: megabyteMonths(),
    ...{ subtotal: 100, tax: 0, total: 100, currency: 'usd' },
    documentUrl: pick([null, 'https://invoice.example']),
    paidAt: pick([null, recent(3)]),
  });
  const event = () => {
    if (next() < 0.1) {
      throw pick(FAILURES);
    }
    return {
      id: 'evt_1',
      type: 'customer.subscription.updated',
      occurredAt: recent(1),
      subscriptionId: pick([null, '', 'sub_1', 'sub_1']),
      invoiceId: pick([null, '', 'in_1', 'in_1']),
      problem: pick([null, '', 'Price price_9 is not configured']),
    };
  };

  const transaction = {
    getSubscriptionForUpdate: () => existing,
    updateSubscription: (_, state) => (next() < 0.3 ? { ...existing, status: state.status } : saved(state)),
    createSubscription: saved,
    createStatusChange: () => undefined,
  };
  const dependencies = {
    billing: {
      ensureEnabled: sync(() => {
        if (!isEnabled) {
          throw FAILURES[0];
        }
      }),
      reportFinalUsage: () => undefined,
    },
    customers: {
      getCustomerByProviderId: () => (unlinked ? undefined : { id: 'c1', userId: 'ada', providerCustomerId: 'cus_1' }),
      createCustomer: (customer) => ({ id: 'c2', ...customer }),
    },
    subscriptions: {
      withTransaction: (operation) => operation(mock('transaction', transaction)),
      getProviderEvent: () => maybe(0.1, () => ({ id: 'known' })),
      createProviderEvent: () => undefined,
      getLatestSubscriptionByUser: () => maybe(0.9, () => subscription({ cancelAt: pick([null, at(3), ...soon]) })),
      saveStatement: () => undefined,
      getPaidStatementsMissingPaidAt: () => list(4, (index) => ({ providerInvoiceId: `in_${index}` })),
      setStatementPaidAt: () => undefined,
      markPaidAtChecked: () => undefined,
    },
    provider: {
      name,
      parseEvent: sync(event),
      getSubscription: (id) => (next() < 0.9 ? remote(id) : null),
      getInvoice: invoice,
      cancel: () => undefined,
      reactivate: () => undefined,
    },
    database: { withLock: (lock, key, operation) => operation() },
    users: { getBySub: () => maybe(0.7, () => ({ id: 'ada', disabled: false })) },
  };

  const body = pick([Buffer.from('{"id":"evt_1"}'), Buffer.from([0, 255, 128]), undefined]);
  const headers = pick([{}, { 'stripe-signature': 't=1,v1=a', 'x-many': ['a', 'b'], 'x-none': undefined }]);
  const run = pick([
    (sut) => sut.handleProviderEvent(body, headers),
    (sut) => sut.handleProviderEvent(body, headers),
    (sut) => sut.handleProviderEvent(body, headers),
    (sut) => sut.syncSubscription('sub_1', 'reason'),
    (sut) => sut.syncSubscription('', ''),
    (sut) => sut.syncStatement('in_1'),
    (sut) => sut.syncStatement('in_1'),
    (sut) => sut.cancel('ada'),
    (sut) => sut.keep('ada'),
    (sut) => sut.keep('ada'),
    (sut) => sut.backfillPaidAt(),
    (sut) => sut.backfillPaidAt(undefined),
    (sut) => sut.backfillPaidAt(pick([0, 1, 1.5, -1])),
  ]);
  return { settings, dependencies, run };
};

compareServices({
  ...{ Original, Ported, env, scenario },
  rounds: 5000,
  failures: FAILURES,
  sees: [
    'Rejected a stripe event: out of place',
    'Rejected a fake event: out of place',
    'Invalid event signature',
    'Price price_9 is not configured',
    'nothing to apply',
    'it is for another product, or stripe no longer has it',
    'its customer is not linked to an account',
    'needs billing country review: null is not a self-payment country',
    'needs billing country review: FR is not a self-payment country',
    'customer c1 already has an open subscription',
    'customer c2 already has an open subscription',
    'You have no subscription to cancel',
    'There is no scheduled cancellation to undo',
    'Could not backfill the payment time of statement in_3',
    'numeric code',
    'foreign key',
    'returned',
  ],
});
