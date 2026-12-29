import { DAY, NOW } from './services.mjs';

const HOUR = 3_600_000;

export const USERS = ['ada', 'bob', 'cleo', 'dan'];
export const STATUSES = ['new', 'active', 'active', 'active', 'inactive'];
export const REASONS = [null, 'payment_failed', 'payment_failed', 'cancelled'];

/** Random rows of the billing tables, around a `NOW` that is on a UTC day boundary for some of them. */
export const billingRows = (random) => {
  const { next, pick, list } = random;
  const integer = (limit) => Math.floor(next() * limit);
  const at = (days) => new Date(NOW + days * DAY + pick([0, 1, -1, 2.5 * HOUR, 12 * HOUR, 14.5 * HOUR]));
  const recent = (days) => at(-integer(days));
  const day = (days) => new Date(NOW + days * DAY).toISOString().slice(0, 10);
  const bytes = () => pick([0, 1, 999_999, 1e9, 5e9, 1e12, 3.3e12, integer(1e13)]);
  const megabyteMonths = () => pick([0, 1, 125_952, 1_000_000, integer(2_000_000)]);

  const subscription = (extra = {}) => ({
    id: pick(['s1', 's2', 's3']),
    billingCustomerId: 'c1',
    provider: 'stripe',
    providerSubscriptionId: pick(['sub_1', 'sub_2']),
    providerPriceId: pick(['price_1', 'price_2']),
    route: pick(['provider_merchant', 'self_managed']),
    status: pick(STATUSES),
    currency: 'usd',
    startedAt: recent(60),
    currentPeriodStart: recent(30),
    currentPeriodEnd: at(integer(30)),
    cancelAt: pick([null, null, at(integer(20) - 5)]),
    endedAt: pick([null, null, recent(10)]),
    inactiveReason: pick(REASONS),
    billingCountry: pick([null, 'US', 'FR']),
    paymentFailedAt: pick([null, null, recent(9)]),
    syncedAt: recent(3),
    createdAt: recent(60),
    ...extra,
  });

  const usageRecord = (index = 0) => ({
    id: `u${integer(100)}`,
    billingSubscriptionId: pick(['s1', 's2']),
    day: day(index - 20),
    userIds: [pick(USERS)],
    billableBytes: String(bytes()),
    megabyteMonths: megabyteMonths(),
    unitAmountDecimal: pick(['0.0005', '0.0007', '0', '', '1.5']),
    currency: 'usd',
    reportedAt: pick([null, recent(3)]),
    reportAttempts: integer(3),
    lastReportError: null,
    createdAt: recent(20),
    entitled: next() < 0.4,
    ...pick([{}, {}, { funded: pick([125_952, 500_000, integer(2_000_000)]) }]),
  });

  const statement = (index = 0) => {
    const start = at(-30 * (index + 1));
    return {
      id: `st${integer(30)}`,
      billingSubscriptionId: pick(['s1', 's1', 's2']),
      provider: 'stripe',
      providerInvoiceId: `in_${index}`,
      status: pick(['draft', 'draft', 'open', 'paid', 'void']),
      periodStart: start,
      periodEnd: new Date(start.getTime() + pick([30, 30, 15, 31]) * DAY),
      megabyteMonths: megabyteMonths(),
      subtotal: integer(3) * 100,
      tax: integer(3) * 10,
      total: pick([0, 0, 1, 4200]),
      currency: pick(['usd', 'eur']),
      documentUrl: pick([null, '', 'https://invoice.example']),
      syncedAt: at(0),
      createdAt: recent(30),
      paidAt: pick([null, recent(20)]),
      paidAtCheckedAt: null,
      currentPeriodStart: next() < 0.4 ? start : recent(30),
      cancelAt: pick([null, at(3)]),
      endedAt: pick([null, recent(3)]),
    };
  };

  const grant = () => ({
    endsAt: pick([null, null, at(integer(10) - 5)]),
    revokedAt: pick([null, null, null, recent(5)]),
    createdAt: recent(30),
    freeGigabytes: pick([null, 0, 1, 5, 1000, 5000]),
    requiresSubscription: next() < 0.4,
    keepMinimum: next() < 0.4,
  });

  const lot = (index) => ({
    id: `k${index}`,
    source: pick(['staff', 'offer', 'purchase']),
    createdAt: pick([recent(60), new Date(NOW - 5 * DAY)]),
    endsAt: pick([null, null, at(3), at(7), at(20), recent(5)]),
    revokedAt: pick([null, null, null, recent(5)]),
    amount: pick([500_000, 1_234_567]),
    spent: integer(500_000),
    available: pick([0, 1, 499_999, 500_000, 1_234_567]),
  });

  const creditBalance = () => ({
    available: pick([0, 0, 1500, 499_999, 500_000, 1_234_567]),
    covered: pick([0, 0, integer(500_000)]),
    periodEnd: pick([null, at(3), at(7), at(20)]),
    minimum: 500_000,
    access: next() < 0.6,
    history: [lot(0), ...list(3, (index) => lot(index + 1))],
  });

  const wallet = () => ({ first: recent(9), latest: pick([null, null, recent(1), recent(6)]) });

  const settings = {
    BILLING_STARTS_AT: pick([null, new Date(0), new Date(NOW), new Date(NOW + integer(15) * 1000), recent(40), at(5)]),
    BILLING_MINIMUM_MEGABYTE_MONTHS: pick([0, 125_952, 500_000]),
    BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE: pick([null, null, 0, 300]),
    BILLING_MINIMUM_CHARGE: pick([0, 300, 4200]),
    BILLING_MAX_CARRIED_PERIODS: pick([0, 1, 2]),
    BILLING_RETURN_URL: pick(['', 'https://futo.example/billing?a=b&c']),
    WEB_BASE_URL: pick(['http://localhost:5173', 'https://web.example/base/']),
  };

  return {
    ...{ at, bytes, creditBalance, day, grant, integer, list, megabyteMonths, recent, settings, statement },
    ...{ subscription, usageRecord, wallet },
    maybe: (chance, make) => (next() < chance ? make() : undefined),
  };
};
