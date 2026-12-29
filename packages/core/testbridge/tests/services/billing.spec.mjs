import { jest } from '@jest/globals';
import { env } from '@oracle/env.ts';
import { BillingService as Original } from '@oracle/services/billing.service.ts';
import { BillingService as Ported } from 'src/services/billing.service.js';
import { billingRows, USERS } from '../../js/billing.mjs';
import { settle } from '../../js/outcome.mjs';
import { compareServices, DAY, NOW, sync, TEXTS } from '../../js/services.mjs';

const FAILURES = [
  new Error('unreachable'),
  new TypeError('broken'),
  Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
];

const scenario = (random) => {
  const { pick, list } = random;
  const rows = billingRows(random);
  const { at, creditBalance, integer, maybe, settings, statement, subscription, usageRecord } = rows;
  const exceeded = pick([true, false, false]);
  const bytes = () => (exceeded ? 1e13 : rows.bytes());
  const grant = () =>
    exceeded ? { ...rows.grant(), freeGigabytes: pick([0, 5]), requiresSubscription: false } : rows.grant();
  const enabled = pick([true, true, true, false]);
  const member = pick([true, false]);
  const price = { perTerabyteMonth: pick(['5', '0', '']), currency: 'usd' };
  const prepaid = pick([0, 0.6, 1]);
  const priceFails = pick([true, false, false]);
  const latest = () => maybe(0.85, () => subscription());

  const dependencies = {
    billingAccounts: {
      getMembership: (userId) =>
        maybe(0.8, () => ({ billingAccountId: 'account', ownerId: member ? pick(USERS) : userId })),
      countBackups: () => integer(4),
      sumBillableBytes: bytes,
      sumBillableBytesForUsers: bytes,
      sumBillableBytesByOwner: (ids) => new Map(ids.filter(() => pick([true, true, false])).map((id) => [id, bytes()])),
      getOwnersLeftSince: () => pick([[], [], ['bob'], ['bob', 'cleo']]),
    },
    customers: {
      getCustomerByUser: () => maybe(0.9, () => ({ id: 'c1', userId: 'ada', providerCustomerId: 'cus_1' })),
      getCustomer: (id) => ({ id, userId: 'ada', providerCustomerId: pick(['cus_1', '']) }),
    },
    subscriptions: {
      getLatestSubscription: latest,
      getLatestSubscriptionByUser: latest,
      getStatements: () => list(pick([0, 4, 45]), statement),
      getStatementPeriodsBefore: () =>
        list(4, statement).map(({ periodStart, periodEnd, status, total }) => ({
          ...{ periodStart, periodEnd, status },
          total: pick([total, String(total), 'abc', '1e2']),
        })),
    },
    usage: {
      getUsageRecords: () => list(3, usageRecord),
      getFamilyUserIdsDuring: () => list(3, () => pick(USERS)),
    },
    provider: {
      name: 'stripe',
      isEnabled: sync(() => enabled),
      getCurrentPrice: () => {
        if (priceFails) {
          throw FAILURES[0];
        }
        return price;
      },
      reportUsage: () => undefined,
    },
    users: {
      getById: (id) => maybe(0.9, () => ({ id, sub: 'x', name: pick(TEXTS), email: 'a@b.c', disabled: false })),
    },
    entitlements: {
      getGrants: (ids) => new Map(ids.filter(() => pick([true, true, false])).map((id) => [id, list(4, grant)])),
    },
    credits: {
      balances: async (_, now, currentBytes) => {
        const balance = maybe(prepaid, creditBalance);
        if (!balance || !currentBytes || pick([true, false, false])) {
          return balance;
        }
        const covered = await currentBytes();
        return { ...balance, covered, access: covered < 6e12 };
      },
    },
  };

  const userId = pick([...USERS, '']);
  const known = new Map(USERS.slice(0, integer(5)).map((id) => [id, bytes()]));
  const [start, end] = [at(-integer(30)), at(integer(30))];
  const features = pick([{ billing: true }, { billing: true }, { billing: true }, { billing: false }, {}]);
  const run = pick([
    (sut) => sut.ensureEnabled(),
    (sut) => sut.getStatus(userId),
    (sut) => sut.getStatus(userId),
    (sut) => sut.getStatus(userId),
    (sut) => sut.getUsage(userId),
    (sut) => sut.estimate('s1', start, end),
    (sut) => sut.getCarriedOver('s1', start),
    (sut) => sut.reportFinalUsage(subscription(), end),
    (sut) => sut.getEntitlement(userId),
    (sut) => sut.getCurrentEntitlements(USERS, start),
    (sut) => sut.getCurrentEntitlements(USERS, start, undefined),
    (sut) => sut.getCurrentEntitlements(USERS, new Date(NOW), known),
    (sut) => sut.getCurrentEntitlements([], start),
    (sut) => sut.getPayerId(userId),
    (sut) => sut.getCreditBalance(userId, start),
    (sut) => sut.getCreditBalance(userId, start, pick([undefined, 0, 5e12])),
    (sut) => sut.hasCreditAccess(userId),
    (sut) => sut.hasCreditAccess(userId, start),
    (sut) => sut.ensureBackupAllowed({ id: userId, name: 'Ada', email: '', features }),
    (sut) => sut.ensureBackupAllowed({ id: userId, name: 'Ada', email: '', features }),
    (sut) => sut.ensureBackupAllowed({ id: userId, name: 'Ada', email: '', features }),
    async (sut) => {
      const together = [settle(() => sut.getPricing()), settle(() => sut.getPricing())];
      const answers = await Promise.all(together);
      for (const wait of [1, 5 * 60_000 - 2000, 1000, 1000, DAY, -2 * DAY]) {
        jest.setSystemTime(Date.now() + wait);
        answers.push(await settle(() => sut.getPricing()));
      }
      return answers;
    },
  ]);
  return { settings, dependencies, run };
};

compareServices({
  ...{ Original, Ported, env, scenario },
  rounds: 6000,
  inOrder: false,
  failures: FAILURES,
  sees: [
    'Billing is not enabled',
    'Pricing shows no price until the current price can be read',
    'Billing shows no price until the current price can be read',
    'Your storage exceeds your free allowance.',
    'Your family exceeds its free storage allowance.',
    "Your family's account is inactive because a payment failed.",
    "Ask your family's owner to subscribe on the billing page to start backing up.",
    'Update your payment details at https://futo.example/billing?a=b&c to resume',
    'Your storage credits cannot cover this period.',
    'Your family needs more credits or a subscription.',
    'Subscribe on the billing page to start backing up.',
    'unreachable',
    'returned',
  ],
});
