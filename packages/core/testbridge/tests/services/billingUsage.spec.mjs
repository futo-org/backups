import { env } from '@oracle/env.ts';
import { BillingUsageService as Original } from '@oracle/services/billingUsage.service.ts';
import { BillingUsageService as Ported } from 'src/services/billingUsage.service.js';
import { billingRows, REASONS, STATUSES, USERS } from '../../js/billing.mjs';
import { compareServices, DAY, NOW } from '../../js/services.mjs';

const FAILURES = [new Error('unreachable'), new TypeError(''), Object.assign(new Error('refused'), { code: 'E' })];
const CLUSTERS = ['eu-1', 'us-1', 'dead'];

const scenario = (random) => {
  const { next, pick, list } = random;
  const rows = billingRows(random);
  const { at, bytes, day, grant, integer, maybe, recent, settings, subscription, usageRecord, wallet } = rows;
  const prepaid = pick([0, 0.4, 0.9]);
  const noisy = pick([true, false, false]);

  const statusChange = () => ({
    toStatus: pick(STATUSES),
    fromStatus: pick([null, ...STATUSES]),
    changedAt: recent(12),
  });
  const noon = (days) => new Date(Date.UTC(2026, 2, 10, 12) + days * DAY);
  const toRecord = () => ({
    ...subscription(),
    startedAt: recent(9),
    ...pick([{}, { currentPeriodStart: noon(-6) }, { currentPeriodStart: noon(-12), currentPeriodEnd: noon(-3) }]),
    endedAt: pick([null, null, null, recent(4)]),
    userId: pick([null, '', ...USERS, ...USERS]),
    providerCustomerId: 'cus_1',
    statusChanges: list(3, statusChange).sort((a, b) => b.changedAt - a.changedAt),
    lastRecordedDay: pick([null, null, '', day(-1), day(-3), day(-6)]),
  });
  const stay = () => ({
    userId: pick(USERS),
    ownerId: pick(USERS),
    joinedAt: recent(12),
    leftAt: pick([null, null, recent(5)]),
  });
  const readingsWithin = (from, until) => (index) => ({
    repositoryId: pick(['r1', 'r2', 'r3', 'r4']),
    connectionId: pick(['k1', 'k2']),
    connectionType: pick(['immich', 'restic', 'unknown']),
    sizeBytes: pick([bytes(), 0.1, 1e12]),
    objectCount: integer(1e7),
    timestamp: new Date(Math.min(from.getTime() + Math.floor(index / 2) * 3_600_000, until.getTime() - 1)),
  });
  const unreported = (index) => {
    const start = recent(12);
    return {
      ...usageRecord(index),
      day: day(integer(12) - 12),
      providerCustomerId: 'cus_1',
      currentPeriodStart: start,
      currentPeriodEnd: new Date(start.getTime() + pick([1, 5, 30]) * DAY),
      cancelAt: pick([null, null, at(3)]),
      endedAt: pick([null, null, recent(3)]),
    };
  };
  const toReconcile = () => ({
    ...subscription(),
    userId: 'ada',
    providerCustomerId: 'cus_1',
  });

  const dependencies = {
    billing: {
      getCarriedOver: () => ({
        megabyteMonths: 5,
        chargedMegabyteMonths: pick([0, 0.5, 1e7]),
        periods: integer(3),
        unitAmountDecimal: undefined,
      }),
    },
    billingSubscriptions: { backfillPaidAt: () => undefined, syncSubscription: () => undefined },
    subscriptions: {
      inactivatePaymentFailed: () => pick([0, 1, 12]),
      getStatementPeriod: () => maybe(0.6, () => ({ periodStart: recent(30), periodEnd: at(1) })),
      getSubscriptionsToReconcile: () => (noisy ? list(4, toReconcile) : []),
    },
    usage: {
      getLatestMeterReadings: () =>
        new Map([
          ['eu-1', pick([at(0), new Date(NOW), at(-1)])],
          ['us-1', pick([at(0), at(-2), at(-4)])],
        ]),
      getSubscriptionsToRecord: () => list(5, toRecord),
      getFamilyStays: () => list(4, stay),
      getStorageClusterCodes: () => pick([[], ['eu-1'], ['eu-1'], ['us-1', 'eu-1'], CLUSTERS]),
      getBilledUserIds: () => new Set(list(2, () => pick(USERS))),
      getFamilyUserIdsDuring: () => list(3, () => pick(USERS)),
      getRepositoryReadings: (_, from, until, earliest) => ({
        opening: list(3, readingsWithin(earliest, from)).map((reading) => ({ ...reading, timestamp: from })),
        during: list(8, readingsWithin(from, until)),
      }),
      createUsageRecord: () => undefined,
      getUnreportedUsage: () => (noisy ? list(6, unreported) : []),
      getUsageRecords: () => list(3, usageRecord),
      markUsageReported: () => undefined,
      markUsageReportFailed: () => undefined,
    },
    provider: {
      name: 'stripe',
      usageLimits: { maxEventAgeDays: 35 },
      getPrice: (id) => ({ unitAmountDecimal: id === 'price_1' ? '0.0005' : '', currency: 'usd' }),
      reportUsage: () => undefined,
      getSubscription: (id) =>
        next() < 0.1
          ? null
          : {
              ...subscription(),
              providerSubscriptionId: id,
              providerCustomerId: 'cus_1',
              sub: null,
              inactiveReason: pick(REASONS),
              paymentFailing: next() < 0.5,
            },
    },
    entitlements: { getGrants: (ids) => new Map(ids.map((id) => [id, list(3, grant)])) },
    credits: {
      payers: () => new Map(USERS.filter(() => next() < prepaid).map((id) => [id, wallet()])),
      record: () => undefined,
    },
    audience: {
      usersWithFlag: () => list(6, () => ({ userId: pick([null, '', ...USERS]), email: 'a@b.c', name: 'Ada' })),
    },
  };
  const now = pick([
    new Date(NOW),
    new Date(NOW),
    new Date(Date.UTC(2026, 2, 10)),
    new Date(Date.UTC(2026, 2, 10) - 1),
  ]);
  return { settings, dependencies, run: (sut) => sut.runJobs(now) };
};

compareServices({
  ...{ Original, Ported, env, scenario },
  rounds: 6000,
  failures: FAILURES,
  sees: [
    'Made 1 subscriptions inactive after a failed payment',
    'Storage cluster us-1 has no meter readings since 2026-03-',
    'waits until its price can be read',
    'waits until its billing period is known',
    'was not reported: unreachable',
    'has no such subscription, so it was left as it is',
    'Subscription status differs from the provider (local active, provider inactive)',
    'Failed to reconcile subscription s1',
    'returned',
  ],
});
