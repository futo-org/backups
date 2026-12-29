import { env } from '@oracle/env.ts';
import { BillingAdminService as OriginalAdmin } from '@oracle/services/admin/billingAdmin.service.ts';
import { BillingDashboardService as OriginalDashboard } from '@oracle/services/admin/billingDashboard.service.ts';
import { BillingEntitlementService as OriginalEntitlements } from '@oracle/services/admin/billingEntitlement.service.ts';
import { BillingAdminService } from 'src/services/admin/billingAdmin.service.js';
import { BillingDashboardService } from 'src/services/admin/billingDashboard.service.js';
import { BillingEntitlementService } from 'src/services/admin/billingEntitlement.service.js';
import { billingRows, REASONS, STATUSES } from '../../js/billing.mjs';
import { stopDate } from '../../js/clock.mjs';
import { DAY, NOW } from '../../js/services.mjs';
import {
  authOf,
  compareServices,
  DATES,
  EMAILS,
  failing,
  getter,
  IDS,
  immediate,
  logger,
  NUMBERS,
  TEXTS,
  unreliable,
} from './harness.mjs';

const USERS = ['ada', 'bob', 'cleo', 'dan'];

const pickFields = (object, names) => Object.fromEntries(names.map((name) => [name, object?.[name]]));

// The original passes the whole rows of the user and the entitlement, of which the callee reads these columns.
const withSentFields = ({ outcome, log }) => ({
  outcome,
  log: log.map((entry, index) => {
    if (log[index - 1] !== 'notifications.send ←') {
      return entry;
    }
    const [user, entitlement, ...rest] = entry;
    return [
      pickFields(user, ['id', 'email', 'disabled']),
      pickFields(entitlement, [
        ...['id', 'freeGigabytes', 'requiresSubscription', 'keepMinimum', 'endsAt', 'isCredit'],
      ]),
      ...rest,
    ];
  }),
});

const BRANCHES = {
  carriedOver: ['dashboard.getCarryCandidates', 'billing.getCarriedOver'],
  retention: [
    'dashboard.getStoppedSubscriptions',
    'dashboard.getFamilyPayers',
    'billing.getCurrentEntitlements',
    'dashboard.getLatestSubscriptions',
    'dashboard.getCreditHolderIds',
    'billing.hasCreditAccess',
    'dashboard.getLatestNotices',
  ],
};
const PARALLEL_READS = 15;

// The overview reads in parallel. Which of two branches continues first depends on the number of microtasks between
// their calls, so each branch is compared on its own, after the calls that start all of them.
const byBranch = ({ outcome, log }, method) => {
  if (method !== 'getOverview') {
    return { outcome, log };
  }
  const calls = log.flatMap((entry, index) =>
    typeof entry === 'string' ? [[entry, ...(entry.endsWith('←') ? [log[index + 1]] : [])]] : [],
  );
  const branchOf = ([entry]) =>
    Object.keys(BRANCHES).find((branch) => BRANCHES[branch].includes(entry.slice(0, -2))) ?? 'rest';
  return { outcome, log: [calls.slice(0, PARALLEL_READS), Object.groupBy(calls, branchOf)] };
};

beforeAll(() => stopDate(NOW));

describe('admin services of billing', () => {
  compareServices(
    'BillingAdminService',
    OriginalAdmin,
    BillingAdminService,
    (random, method) => {
      const { pick, list, next } = random;
      const { subscription, statement } = billingRows(random);
      const customer = {
        id: 'c1',
        userId: pick(IDS),
        provider: 'stripe',
        providerCustomerId: pick(TEXTS),
        createdAt: pick(DATES),
        confirmedIp: null,
        confirmedIpAt: null,
      };
      const latest = next() < 0.85 ? subscription({ endedAt: pick([null, null, null, DATES[0]]) }) : undefined;
      const { dependencies, delays } = unreliable(random, {
        billing: { ensureEnabled: immediate(next() < 0.05 ? failing(new Error('Billing is off')) : undefined) },
        customers: {
          getCustomerByUser: next() < 0.9 ? customer : undefined,
          getOpenCheckouts: list(3, (index) => ({
            id: `k${index}`,
            providerCheckoutId: `cs_${index}`,
            route: 'self_managed',
            providerPriceId: 'price_1',
            country: 'US',
          })),
          markCheckoutClosed: undefined,
        },
        subscriptions: {
          getLatestSubscription: latest,
          recordStaffAction: undefined,
          getCustomerStatement: next() < 0.9 ? statement() : undefined,
        },
        provider: {
          isEnabled: immediate(next() < 0.9),
          name: getter('stripe'),
          getCustomerDashboardUrl: immediate(pick(TEXTS)),
          getRecentInvoices: list(3, (index) => ({ providerInvoiceId: `in_${index}`, status: 'paid' })),
          cancelNowAndInvoice: undefined,
          cancel: undefined,
          closeCheckout: undefined,
          resendStatement: undefined,
        },
        sync: {
          syncSubscription: next() < 0.85 ? subscription() : undefined,
          syncStatement: undefined,
          keep: undefined,
        },
      });
      const request = { userId: pick(IDS), staffSub: pick(TEXTS), reason: pick(TEXTS) };
      const parameters = {
        cancel: [{ ...request, immediately: next() < 0.5 }],
        resendStatement: [{ ...request, invoiceId: pick(['in_1', 'in_2', '']) }],
      };
      return { dependencies, delays, parameters: parameters[method] ?? [request] };
    },
    {
      startsAt: NOW,
      reached: {
        getProviderUrl: ['Billing is off', 'This user has no billing customer'],
        resync: ['This user has no eligible subscription', 'This subscription could not be re-synced'],
        cancel: ['This user has no eligible subscription'],
        closeForAccountDeletion: ['This user has open billing that cannot be closed from here'],
        reactivate: ['This user has no eligible subscription'],
        resendStatement: ['Choose a finalised statement for this customer'],
      },
    },
  );

  compareServices(
    'BillingEntitlementService',
    OriginalEntitlements,
    BillingEntitlementService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const { creditBalance } = billingRows(random);
      const entitlement = () => ({
        id: pick(IDS),
        userId: pick([null, ...IDS]),
        domain: pick([null, 'futo.org']),
        endsAt: pick([null, ...DATES]),
        revokedAt: pick([null, ...DATES]),
        revokedBy: pick([null, ...TEXTS]),
        reason: pick(TEXTS),
        createdBy: pick(TEXTS),
        createdAt: pick(DATES),
        freeGigabytes: pick([null, ...NUMBERS]),
        requiresSubscription: next() < 0.5,
        keepMinimum: next() < 0.5,
      });
      const withEmail = () => ({ ...entitlement(), email: pick([null, ...EMAILS]) });
      const { dependencies, delays } = unreliable(random, {
        billing: {
          getPayerId: pick(IDS),
          getEntitlement: pick([
            null,
            {
              endsAt: pick([null, ...DATES]),
              ...partial(
                {
                  freeGigabytes: 5,
                  keepMinimum: true,
                  minimumWaivedGigabytes: 7,
                  minimumWaivedUntil: pick(DATES),
                  overQuota: next() < 0.5,
                  requiresSubscription: true,
                },
                0.4,
              ),
            },
          ]),
        },
        notifications: { send: pick([undefined, 'queued', 'skipped', 'failed']) },
        entitlements: {
          getForUser: list(3, withEmail),
          list: list(3, withEmail),
          create: entitlement(),
          get: next() < 0.8 ? withEmail() : undefined,
          revoke: next() < 0.8 ? entitlement() : undefined,
        },
        credits: {
          balances: next() < 0.6 ? creditBalance() : undefined,
          issue: {
            credit: {
              id: pick(IDS),
              userId: pick(IDS),
              source: 'staff',
              reference: pick(IDS),
              megabyteMonths: '500000',
              reason: pick(TEXTS),
              createdBy: pick(TEXTS),
              createdAt: pick(DATES),
              endsAt: pick([null, ...DATES]),
              revokedAt: null,
              revokedBy: null,
            },
            created: next() < 0.7,
          },
          revoke: next() < 0.7 ? { id: pick(IDS) } : undefined,
        },
        users: {
          getById:
            next() < 0.85
              ? {
                  id: pick(IDS),
                  sub: 'x',
                  name: pick(TEXTS),
                  email: pick(EMAILS),
                  disabled: next() < 0.3,
                  createdAt: DATES[0],
                  deletionRequestedAt: null,
                }
              : undefined,
        },
        logger: logger(),
      });
      const auth = authOf(random);
      const endsAt = pick([null, null, new Date(NOW), new Date(NOW + 500), new Date(NOW + 1500), new Date(NOW + DAY)]);
      const options = () =>
        partial(
          { requiresSubscription: pick([true, false, undefined]), keepMinimum: pick([true, false, undefined]) },
          0.4,
        );
      const parameters = {
        getUserEntitlements: [pick(IDS)],
        listEntitlements: [],
        addUserEntitlement: [
          auth,
          pick(IDS),
          {
            endsAt,
            reason: pick(TEXTS),
            ...options(),
            ...partial(
              { freeGigabytes: pick([undefined, ...NUMBERS]), emailTemplate: pick([undefined, 'general', 'beta']) },
              0.4,
            ),
          },
        ],
        addDomainEntitlement: [auth, { domain: pick(['futo.org', '']), endsAt, reason: pick(TEXTS), ...options() }],
        revokeEntitlement: [auth, pick(IDS)],
        issueStorageCredits: [
          auth,
          pick(IDS),
          {
            requestId: pick(IDS),
            gigabyteMonths: pick([0, 0.1, 1, 500, 9_007_199]),
            endsAt,
            reason: pick(TEXTS),
            ...partial({ emailTemplate: pick([undefined, 'generic', 'thank_you']) }, 0.4),
          },
        ],
        revokeStorageCredits: [auth, pick(IDS), pick(IDS)],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      startsAt: NOW,
      normalize: withSentFields,
      reached: {
        getUserEntitlements: ['User not found'],
        addUserEntitlement: ['User not found', 'Choose an end date in the future'],
        addDomainEntitlement: ['Choose an end date in the future'],
        revokeEntitlement: ['Entitlement not found', 'This entitlement is already revoked'],
        issueStorageCredits: ['User not found', 'Choose an end date in the future'],
        revokeStorageCredits: ['These credits cannot be withdrawn. Refresh the balance.'],
      },
    },
  );

  compareServices(
    'BillingDashboardService',
    OriginalDashboard,
    BillingDashboardService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const { at, day, integer, megabyteMonths, recent, settings, subscription } = billingRows(random);
      const row = (extra = {}) => ({
        subscriptionId: `s${integer(5)}`,
        provider: 'stripe',
        providerSubscriptionId: `sub_${integer(5)}`,
        status: pick(STATUSES),
        inactiveReason: pick(REASONS),
        route: 'self_managed',
        currency: pick(['usd', 'eur']),
        currentPeriodStart: recent(30),
        currentPeriodEnd: at(integer(30)),
        cancelAt: pick([null, at(3)]),
        endedAt: pick([null, null, recent(100)]),
        paymentFailedAt: pick([null, recent(100)]),
        userId: pick([null, '', ...USERS, ...USERS]),
        email: pick([null, ...EMAILS]),
        ...extra,
      });
      const withInactivity = () => row({ inactiveSince: pick([null, null, recent(100)]) });
      const page = (limit, make) => ({ total: pick(NUMBERS), items: list(limit, make) });
      const count = () => integer(5);
      const carryPages = next() < 0.15 ? [100, integer(3)] : next() < 0.1 ? [100, 100, 100, 0] : [integer(5)];
      const holders = new Set([...USERS, 'eve', ''].filter(() => next() < 0.6));
      const covered = new Set([...USERS, 'eve'].filter(() => next() < 0.6));
      const isMany = next() < 0.1;
      const allowance = () =>
        pick([
          null,
          { endsAt: null, ...partial({ freeGigabytes: 5, overQuota: pick([true, false, undefined]) }, 0.5) },
        ]);
      const { dependencies, delays } = unreliable(
        random,
        {
          dashboard: {
            getSubscriptionCounts: {
              new: count(),
              active: count(),
              pastDue: count(),
              inactive: count(),
              paused: count(),
              cancelling: count(),
              endedRecently: count(),
            },
            countCustomers: count(),
            countEntitledUsers: count(),
            getCurrentPeriodUsage: list(6, () => ({
              subscriptionId: pick(IDS),
              currency: pick(['usd', 'eur', 'EUR', 'é', '']),
              unitAmountDecimal: pick(['0.0005', '0', '', '1.5', 'x']),
              megabyteMonths: megabyteMonths(),
              days: integer(3),
              entitledDays: integer(3),
              ...partial({ funded: pick([0, 125_952, 500_000]) }, 0.2),
            })),
            getStatementTotals: list(4, () => ({
              currency: pick(['usd', 'eur', 'gbp', 'é']),
              outstanding: count() * 100,
              outstandingCount: count(),
              paid: count(),
            })),
            getOutstandingStatements: page(3, () => ({
              providerInvoiceId: pick(IDS),
              status: 'open',
              periodStart: recent(30),
              periodEnd: recent(3),
              currency: 'usd',
              documentUrl: pick([null, 'https://x']),
              paymentFailedAt: pick([null, recent(3)]),
              userId: pick([null, ...USERS]),
              email: pick([null, ...EMAILS]),
              amount: count(),
              ...partial({ matching: '3' }, 0.5),
            })),
            getPaymentFailures: page(5, withInactivity),
            getUnreportedUsageSummary: {
              records: count(),
              stale: count(),
              failing: count(),
              oldestDay: pick([null, recent(9)]),
            },
            getUnreportedUsage: page(3, () =>
              row({
                days: count(),
                oldestDay: new Date(day(-integer(9))),
                reportAttempts: count(),
                lastReportError: pick([null, ...TEXTS]),
              }),
            ),
            getCarryCandidates: (limit, offset) =>
              Array.from({ length: carryPages[offset / limit] }, (_, index) =>
                row({ subscriptionId: `s${offset + index}` }),
              ),
            getRenewals: page(3, row),
            getCancellations: page(3, row),
            getStoppedSubscriptions: Array.from({ length: isMany ? 70 : integer(6) }, withInactivity),
            getFamilyPayers: new Map(
              USERS.flatMap((user) => (next() < 0.3 ? [[user, pick([...USERS, 'eve', ''])]] : [])),
            ),
            getLatestSubscriptions: new Map(
              [...USERS, 'eve'].flatMap((user) => (next() < 0.5 ? [[user, subscription()]] : [])),
            ),
            getCreditHolderIds: (ids) => ids.filter((id) => holders.has(id)),
            getLatestNotices: new Map(
              USERS.flatMap((user) => (next() < 0.5 ? [[user, { kind: 'reminder', createdAt: recent(9) }]] : [])),
            ),
            getNoticeCounts: list(2, () => ({ kind: pick(['enabled', 'reminder']), count: count() })),
            getRecentNotices: page(3, () => ({
              id: pick(IDS),
              kind: 'payment_failed',
              createdAt: recent(9),
              userId: pick(USERS),
              email: pick(EMAILS),
              ...partial({ matching: '3' }, 0.5),
            })),
          },
          billing: {
            getCarriedOver: (id) => {
              const isCarrying = Number(id.slice(1)) % 3 !== 0;
              return {
                megabyteMonths: 1500.5,
                chargedMegabyteMonths: 2000,
                periods: isCarrying ? 2 : 0,
                unitAmountDecimal: ['0.0005', undefined, ''][Number(id.slice(1)) % 5] ?? '0.0007',
              };
            },
            hasCreditAccess: (id) => covered.has(id),
            getCurrentEntitlements: (ids) =>
              new Map(
                ids.flatMap((id, index) =>
                  index % 4 === 3 ? [] : [[id, { withoutSubscription: allowance(), subscriberOnly: null }]],
                ),
              ),
          },
          provider: {
            isEnabled: immediate(next() < 0.9),
            name: getter('stripe'),
            getPaymentFailure: (id) =>
              ({
                sub_0: undefined,
                sub_1: null,
                sub_2: failing(new Error('Stripe is down')),
              })[id] ?? {
                amountDue: 4200,
                currency: 'usd',
                paymentUrl: 'https://pay.example',
                card: { brand: 'visa', last4: '4242' },
                reason: null,
                needsAuthentication: false,
              },
          },
        },
        0.01,
      );
      const parameters = { getOverview: pick([[], [new Date(NOW - 5 * DAY + 1)]]), getPaymentFailureDetails: [] };
      return {
        dependencies,
        delays,
        parameters: parameters[method],
        prepare: () => Object.assign(env, settings),
      };
    },
    { startsAt: NOW, normalize: byBranch },
  );
});
