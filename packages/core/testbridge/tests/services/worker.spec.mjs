import { env } from '@oracle/env.ts';
import { workerEnv } from '@oracle/env.worker.ts';
import { AccountDeletionService as OriginalDeletion } from '@oracle/services/worker/accountDeletion.service.ts';
import { BackupOverdueService as OriginalOverdue } from '@oracle/services/worker/backupOverdue.service.ts';
import { BetaInvitesService as OriginalBetaInvites } from '@oracle/services/worker/betaInvites.service.ts';
import { BillingMetricsService as OriginalBillingMetrics } from '@oracle/services/worker/billingMetrics.service.ts';
import { BillingNoticeService as OriginalNotices } from '@oracle/services/worker/billingNotice.service.ts';
import { BillingUsageJobService as OriginalUsageJob } from '@oracle/services/worker/billingUsageJob.service.ts';
import { EmailSchedulerService as OriginalScheduler } from '@oracle/services/worker/emailScheduler.service.ts';
import { InviteMetricsService as OriginalInviteMetrics } from '@oracle/services/worker/inviteMetrics.service.ts';
import { MetricsService as OriginalMetrics } from '@oracle/services/worker/metrics.service.ts';
import { StorageOfferEmailService as OriginalOfferEmail } from '@oracle/services/worker/storageOfferEmail.service.ts';
import { TicketCleanupService as OriginalCleanup } from '@oracle/services/worker/ticketCleanup.service.ts';
import { Duration } from 'luxon';
import { AccountDeletionService } from 'src/services/worker/accountDeletion.service.js';
import { BackupOverdueService } from 'src/services/worker/backupOverdue.service.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { BillingMetricsService } from 'src/services/worker/billingMetrics.service.js';
import { BillingNoticeService } from 'src/services/worker/billingNotice.service.js';
import { BillingUsageJobService } from 'src/services/worker/billingUsageJob.service.js';
import { EmailSchedulerService } from 'src/services/worker/emailScheduler.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { StorageOfferEmailService } from 'src/services/worker/storageOfferEmail.service.js';
import { TicketCleanupService } from 'src/services/worker/ticketCleanup.service.js';
import { billingRows, REASONS } from '../../js/billing.mjs';
import { stopDate } from '../../js/clock.mjs';
import { DAY, NOW } from '../../js/services.mjs';
import {
  compareServices,
  DATES,
  EMAILS,
  failing,
  IDS,
  immediate,
  logger,
  NUMBERS,
  TEXTS,
  unreliable,
  withoutHash,
} from './harness.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CURRENCIES = ['usd', 'eur', 'jpy', 'kwd', 'USD'];
const NOTICES = [
  'credits_low',
  'credits_exhausted',
  'allowance_exceeded',
  'enabled',
  'reminder',
  'payment_failed',
  'payment_paused',
  'cancellation_scheduled',
  'cancellation_ended',
];

const lockOf = (next) => ({
  tryWithLock: async (_, work) => {
    if (next() < 0.9) {
      await work();
    }
  },
});

const gauges = (note) => ({
  getGauge: immediate((name, options) => {
    return { record: (...parameters) => note(`${name} ←`, parameters) };
  }),
});

const callsIn = (log) =>
  log.flatMap((entry, index) =>
    typeof entry === 'string' && /[←→]$/.test(entry) ? [[entry, ...(entry.endsWith('←') ? [log[index + 1]] : [])]] : [],
  );

// Two parts of a method run in parallel. Which continues first depends on the number of microtasks between its calls,
// so each part is compared on its own.
const byPart =
  (partOf) =>
  ({ outcome, log }) => {
    const partOfCall = ([entry, parameters]) => {
      const name = entry.slice(0, -2);
      return name === 'metricService.getGauge' ? 'gauges' : partOf(name, parameters);
    };
    return { outcome, log: Object.groupBy(callsIn(log), partOfCall) };
  };

const environmentOf = ({ pick }) => ({ NODE_ENV: pick(['development', 'development', 'production', 'test']) });

beforeAll(() => stopDate(NOW));

describe('worker services', () => {
  compareServices(
    'AccountDeletionService',
    OriginalDeletion,
    AccountDeletionService,
    (random, method, note) => {
      const { pick, list, next } = random;
      const cluster = (clusterCode) => ({
        siteCode: 'eu',
        clusterCode,
        rgw: {
          purgeBucket: async (id) => {
            note(`${clusterCode} purges`, id);
            if (id === '2') {
              throw new Error('RGW is down');
            }
          },
        },
      });
      const clusters = [cluster('eu-1'), cluster('eu-2'), cluster('eu-1')].slice(pick([0, 0, 1]));
      const { dependencies, delays } = unreliable(random, {
        logger: logger(),
        database: lockOf(next),
        users: { getDueForDeletion: list(4, (index) => ({ id: `u${index}` })), deleteAccount: undefined },
        repositories: {
          getStorageByUser: () =>
            list(4, () => ({
              id: pick(['1', '3', 'é', '1', '2']),
              storageClusterCode: pick(['eu-1', 'eu-1', 'eu-2', 'gone']),
            })),
        },
        fleet: { clusters: immediate(next() < 0.05 ? failing(new Error('No topology')) : clusters) },
      });
      const hours = pick([25, 25, 0, 1.5, -1]);
      return {
        dependencies,
        delays,
        parameters: { run: [], deleteDue: [new Date(NOW + pick([0, 1, -DAY]))] }[method],
        prepare: () => Object.assign(workerEnv, { ACCOUNT_DELETION_DELAY_HOURS: Duration.fromObject({ hours }) }),
      };
    },
    { startsAt: NOW, alwaysReturns: ['run', 'deleteDue'] },
  );

  compareServices(
    'BackupOverdueService',
    OriginalOverdue,
    BackupOverdueService,
    (random, method) => {
      const { pick, list, next } = random;
      const at = () => new Date(NOW - Math.floor(next() * 6 * DAY));
      const date = () => pick([null, null, undefined, at(), at()]);
      const candidate = (index) => ({
        repositoryId: `r${index}`,
        schedules: list(2, () => ({
          cron: next() < 0.98 ? pick(['0 2 * * *', '*/15 * * * *', '0 0 1 * *', '30 9 * * 2']) : 'nonsense',
          timezone: pick(['UTC', 'Europe/Paris', 'America/New_York']),
        })),
        graceSeconds: pick([0, 90, 1.5, 3600]),
        scheduleUpdatedAt: at(),
        overdueSince: next() < 0.95 ? at() : null,
        repositoryName: pick(TEXTS),
        connectionId: pick(['k1', 'k2', 'k3']),
        connectionName: pick(TEXTS),
        email: pick(EMAILS),
        lastSuccessfulBackup: date(),
        lastStarted: date(),
        lastBackup: date(),
        lastBackupStatus: pick([null, undefined, 'complete', 'warn', 'failed', 'incomplete', 'cancelled']),
        onOverdue: pick([null, undefined, true, true, false]),
        overdueGraceHours: pick([null, undefined, 0, 6, 48]),
      });
      const { dependencies, delays } = unreliable(random, {
        schedules: {
          getOverdueCandidates: list(4, candidate),
          markOverdue: undefined,
          getUnannouncedOverdue: list(5, candidate),
          markAnnounced: undefined,
          countAttemptsSince: () => ({ failed: pick([0, 1, 5]), skipped: pick([0, 0, 1, 7]) }),
        },
        suppressions: { reasons: () => pick([[], [], ['unsubscribed'], ['bounced'], ['unsubscribed', 'complained']]) },
        database: lockOf(next),
        email: { isEnabled: immediate(next() < 0.9), send: undefined },
        logger: logger(),
      });
      return {
        dependencies,
        delays,
        parameters: { checkSchedules: [], markOverdue: [new Date(NOW + pick([0, 1, DAY]))] }[method],
        prepare: () => Object.assign(env, { WEB_BASE_URL: 'https://web.example/base/' }),
      };
    },
    { startsAt: NOW, normalize: withoutHash, reached: { markOverdue: [/^Unknown alias/] } },
  );

  compareServices(
    'BetaInvitesService',
    OriginalBetaInvites,
    BetaInvitesService,
    (random, method, note) => {
      const { pick } = random;
      const { dependencies, delays } = unreliable(
        random,
        { logger: logger(), invites: { getBackedUpAccountCount: pick(NUMBERS) }, metricService: gauges(note) },
        0.3,
      );
      return { dependencies, delays, parameters: [] };
    },
    { alwaysReturns: ['onApplicationBootstrap', 'sync'] },
  );

  compareServices(
    'InviteMetricsService',
    OriginalInviteMetrics,
    InviteMetricsService,
    (random, method, note) => {
      const { pick, list } = random;
      const { dependencies, delays } = unreliable(
        random,
        {
          logger: logger(),
          allowlist: {
            countInvites: list(9, () => ({
              source: pick(['discord', 'email', 'other', 'unknown']),
              state: pick(['staged', 'invited', 'used']),
              count: pick(NUMBERS),
            })),
          },
          inviteCodes: {
            countUses: list(4, () => ({ name: pick(TEXTS), maxUses: pick([null, ...NUMBERS]), uses: pick(NUMBERS) })),
          },
          metricService: gauges(note),
        },
        0.2,
      );
      const settings = environmentOf(random);
      return { dependencies, delays, parameters: [], prepare: () => Object.assign(env, settings) };
    },
    {
      normalize: byPart((name, parameters) =>
        /code/i.test(name === 'logger.error' ? parameters[1] : name) ? 'invite codes' : 'allowlist',
      ),
      alwaysReturns: ['onApplicationBootstrap', 'sync'],
    },
  );

  compareServices(
    'MetricsService',
    OriginalMetrics,
    MetricsService,
    (random, method, note) => {
      const { pick, list, next } = random;
      const cluster = (clusterCode) => {
        const buckets = list(5, () => ({
          bucket: pick([...IDS, 'gone']),
          bytes: pick(NUMBERS),
          objects: pick(NUMBERS),
        }));
        const failsAt = next() < 0.2 ? pick([0, 1, 2]) : undefined;
        return {
          siteCode: 'eu',
          clusterCode,
          rgw: {
            async *getBucketStats() {
              note(`${clusterCode} lists`);
              for (const [index, bucket] of buckets.entries()) {
                if (index === failsAt) {
                  throw new Error('RGW is down');
                }
                yield bucket;
              }
              note(`${clusterCode} ends`);
            },
          },
        };
      };
      const clusters = [cluster('eu-1'), cluster('eu-2')].slice(pick([0, 0, 1, 2]));
      const { dependencies, delays } = unreliable(random, {
        logger: logger(),
        fleet: { clusters: immediate(next() < 0.1 ? failing(new Error('No topology')) : clusters) },
        meter: { record: undefined },
        repositories: {
          getAll: list(5, () => ({
            id: pick(IDS),
            userId: pick(['u1', 'u2']),
            siteCode: next() < 0.85 ? 'eu' : 'us',
            storageClusterCode: pick(['eu-1', 'eu-1', 'eu-2']),
          })),
        },
        connectionMetrics: {
          getRollups: list(4, () => ({
            connectionId: pick(IDS),
            type: pick(['immich', 'restic', 'unknown']),
            sizeBytes: pick(NUMBERS),
            objectCount: pick(NUMBERS),
            repositoryCount: pick(NUMBERS),
          })),
          upsert: undefined,
        },
        metricService: gauges(note),
      });
      const settings = environmentOf(random);
      return { dependencies, delays, parameters: [], prepare: () => Object.assign(env, settings) };
    },
    { reached: { sync: ['duplicate', 'broken'] } },
  );

  const TASKS = {
    'subscriptions.countOpenByStatus': 'subscriptions',
    billing_subscriptions: 'subscriptions',
    'metrics.freeStorage': 'free storage',
    'provider.isEnabled': 'revenue',
    'subscriptions.getActiveSubscriberUsage': 'revenue',
    'entitlements.getGrants': 'revenue',
    'provider.getCurrentPrice': 'revenue',
    billing_expected_monthly_revenue: 'revenue',
    billing_paying_storage_bytes: 'revenue',
    'metrics.countOpenSubscriptionsByState': 'states',
    'metrics.countEndedSubscriptions': 'states',
    'metrics.countUpcoming': 'states',
    billing_subscription_states: 'states',
    billing_subscriptions_ended_30d: 'states',
    billing_renewals_next_7d: 'states',
    billing_cancellations_next_7d: 'states',
    'metrics.countCustomers': 'customers',
    'metrics.countEntitledUsers': 'customers',
    billing_customers: 'customers',
    billing_entitled_users: 'customers',
    'metrics.sumOutstandingStatements': 'statements',
    'metrics.sumRecentStatements': 'statements',
    billing_statements_outstanding: 'statements',
    billing_statements_outstanding_amount: 'statements',
    billing_statements_amount_30d: 'statements',
    'metrics.getUsageReportingHealth': 'usage',
    billing_usage_unreported_days: 'usage',
    billing_usage_unreported_oldest_age_seconds: 'usage',
    billing_usage_report_failures: 'usage',
    'metrics.storageCredits': 'credits',
    billing_storage_credit_megabyte_months: 'credits',
    'metrics.countNoticesByKind': 'notices',
    billing_notices_recorded_24h: 'notices',
    billing_notices_recorded_30d: 'notices',
  };
  const PERIODS =
    /^(billing\.estimate|metrics\.getOpenSubscriptions|billing_current_period_.*|billing_carried_over_.*)$/;
  const FAILURES = {
    'Failed to count billing subscriptions; skipping': 'subscriptions',
    'Failed to measure free storage; skipping': 'free storage',
    'Failed to estimate monthly revenue; skipping': 'revenue',
    'Failed to count billing subscription states; skipping': 'states',
    'Failed to count billing customers; skipping': 'customers',
    'Failed to sum billing statements; skipping': 'statements',
    'Failed to read usage reporting health; skipping': 'usage',
    'Failed to measure storage credits; skipping': 'credits',
    'Failed to count billing notices; skipping': 'notices',
    'Failed to estimate open billing periods; skipping': 'periods',
  };

  const taskOf = (name, parameters) => {
    if (PERIODS.test(name)) {
      return 'periods';
    }
    const task =
      FAILURES[name === 'logger.error' && parameters[1]] ??
      (name.startsWith('billing_free_storage_') ? 'free storage' : TASKS[name]);
    if (!task) {
      throw new Error(`No task calls ${name} with ${parameters}`);
    }
    return task;
  };

  compareServices(
    'BillingMetricsService',
    OriginalBillingMetrics,
    BillingMetricsService,
    (random, method, note) => {
      const { pick, list, next } = random;
      const { bytes, grant, recent, settings } = billingRows(random);
      const count = () => Math.floor(next() * 5);
      const currency = () => pick(CURRENCIES);
      const price = () => ({
        perTerabyteMonth: pick(['500', '712.5', '0']),
        currency: pick(['usd', 'eur']),
      });
      const { dependencies, delays } = unreliable(random, {
        logger: logger(),
        subscriptions: {
          countOpenByStatus: () => list(3, () => ({ status: pick(['new', 'active', 'inactive']), count: count() })),
          getActiveSubscriberUsage: () =>
            list(5, (index) => ({
              userId: `u${index % 4}`,
              providerPriceId: pick(['p1', 'p2']),
              billableBytes: bytes(),
              storedBytes: bytes(),
            })),
        },
        entitlements: {
          getGrants: (ids) => new Map(ids.flatMap((id) => (next() < 0.5 ? [[id, list(3, grant)]] : []))),
        },
        provider: { isEnabled: immediate(next() < 0.9), getCurrentPrice: price },
        metrics: {
          countOpenSubscriptionsByState: () =>
            list(6, () => ({
              status: pick(['new', 'active', 'active', 'inactive']),
              inactiveReason: pick(REASONS),
              pastDue: next() < 0.4,
              cancelling: next() < 0.4,
              count: count(),
            })),
          countEndedSubscriptions: () => list(3, () => ({ inactiveReason: pick(REASONS), count: count() })),
          countUpcoming: () => ({ renewals: count(), cancellations: count() }),
          countCustomers: count,
          countEntitledUsers: count,
          sumOutstandingStatements: () =>
            list(4, () => ({
              currency: currency(),
              status: pick(['open', 'uncollectible']),
              count: count(),
              total: 12_345,
            })),
          sumRecentStatements: () =>
            list(4, () => ({ currency: currency(), status: pick(['paid', 'open']), total: count() * 111 })),
          getUsageReportingHealth: () => ({
            unreported: count(),
            failing: count(),
            oldestCreatedAt: pick([null, recent(4), new Date(NOW + DAY), new Date(NOW - 1500)]),
          }),
          storageCredits: () =>
            list(3, (index) => ({
              id: pick([`${index}`, 'direct']),
              issued: bytes(),
              spent: bytes(),
              available: bytes(),
            })),
          countNoticesByKind: () => list(4, () => ({ kind: pick(NOTICES), count: count() })),
          freeStorage: () =>
            list(4, () => ({
              source: pick(['offer', 'direct', 'domain']),
              id: pick(['1', '2']),
              name: pick(TEXTS),
              claims: count(),
              payers: count(),
              granted: bytes(),
              covered: bytes(),
              stored: bytes(),
            })),
          getOpenSubscriptions: () =>
            list(5, (index) => ({
              id: `s${index}`,
              currency: next() < 0.98 ? currency() : 'x',
              currentPeriodStart: recent(9),
              currentPeriodEnd: recent(2),
            })),
        },
        billing: {
          estimate: () => ({
            megabyteMonths: 1,
            chargedMegabyteMonths: 1,
            amount: count() * 101,
            carriedOverAmount: count(),
            carriedOverPeriods: count() % 3,
          }),
        },
        metricService: gauges(note),
      });
      const environment = { ...settings, ...environmentOf(random) };
      return {
        dependencies,
        delays,
        parameters: [],
        times: pick([1, 2, 3]),
        prepare: () => Object.assign(env, environment),
      };
    },
    {
      startsAt: NOW,
      normalize: byPart(taskOf),
      alwaysReturns: ['onApplicationBootstrap', 'sync', 'syncOpenPeriods'],
    },
  );

  compareServices(
    'BillingNoticeService',
    OriginalNotices,
    BillingNoticeService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const { at, bytes, creditBalance, integer, recent, settings, subscription, wallet } = billingRows(random);
      const users = list(5, (index) => ({
        email: pick(EMAILS),
        name: pick(TEXTS),
        userId: next() < 0.92 ? `u${index}` : null,
      }));
      const balances = new Map(users.map(({ userId }) => [userId, next() < 0.8 ? creditBalance() : undefined]));
      const lots = ({ periodEnd, history } = creditBalance()) => [
        'k0',
        'k1',
        periodEnd?.toISOString() ?? history[0].id,
      ];
      const startsAt = pick([null, at(-2), at(-2), new Date(NOW), at(1), at(3), at(7), at(14), at(29), at(60)]);
      const day = startsAt?.toISOString().slice(0, 10);
      const sentOf = (kinds) =>
        users.flatMap(({ userId }) =>
          kinds.flatMap((kind) =>
            next() < 0.4
              ? [
                  {
                    userId: userId ?? 'x',
                    kind,
                    reference:
                      {
                        reminder: `${day}:${pick([1, 7, 14, 30])}`,
                        allowance_exceeded: '5:permanent',
                        credits_low: pick(lots(balances.get(userId))),
                        credits_exhausted: 'k0',
                      }[kind] ?? 's1',
                    createdAt: at(-pick([0, 1, 10, 40])),
                  },
                ]
              : [],
          ),
        );
      const allowance = (freeGigabytes, overQuota) => ({
        endsAt: pick([null, null, at(4)]),
        ...partial(
          { freeGigabytes, keepMinimum: next() < 0.5, minimumWaivedGigabytes: 1, minimumWaivedUntil: at(9), overQuota },
          0.15,
        ),
      });
      const { dependencies, delays } = unreliable(
        random,
        {
          credits: {
            payers: new Map(users.flatMap(({ userId }) => (userId && next() < 0.6 ? [[userId, wallet()]] : []))),
          },
          notices: {
            getNotices: sentOf,
            getSubscriptionsToNotify: list(5, (index) => ({
              id: `s${index}`,
              providerSubscriptionId: pick(['sub_1', 'sub_2', 'sub_3']),
              status: pick(['active', 'active', 'inactive', 'new']),
              inactiveReason: pick(REASONS),
              cancelAt: pick([null, new Date(NOW), at(5)]),
              endedAt: pick([null, null, null, recent(20)]),
              paymentFailedAt: pick([null, recent(9)]),
              userId: `u${index}`,
              email: pick(EMAILS),
              wasActive: next() < 0.8,
              inactiveSince: pick([
                null,
                recent(3),
                recent(60),
                ...[-1, 0, 1].map((ms) => new Date(NOW - 7 * DAY + ms)),
              ]),
            })),
            record: undefined,
          },
          audience: { usersWithFlag: users },
          billingAccounts: {
            getFamilyMemberIds: new Set(users.flatMap(({ userId }) => (userId && next() < 0.15 ? [userId] : []))),
            sumStoredBytes: bytes,
            sumBillableBytes: bytes,
            countBackups: () => integer(3),
          },
          billing: {
            getCreditBalance: (id) => balances.get(id),
            hasCreditAccess: () => next() < 0.5,
            getCurrentEntitlements: (ids) =>
              new Map(
                ids.flatMap((id) =>
                  next() < 0.5
                    ? [
                        [
                          id,
                          {
                            withoutSubscription: pick([
                              null,
                              allowance(5, true),
                              allowance(5, true),
                              allowance(undefined, false),
                            ]),
                            subscriberOnly: pick([
                              null,
                              null,
                              { ...allowance(100, false), requiresSubscription: true },
                            ]),
                          },
                        ],
                      ]
                    : [],
                ),
              ),
          },
          subscriptions: {
            getLatestSubscriptionByUser: () => (next() < 0.4 ? subscription() : undefined),
          },
          provider: {
            isEnabled: immediate(next() < 0.9),
            getCurrentPrice: { perTerabyteMonth: '500', currency: pick(['usd', 'eur']) },
            getPaymentFailure: (id) =>
              ({ sub_1: undefined, sub_2: failing(new Error('Stripe is down')) })[id] ?? {
                amountDue: pick([4200, 0]),
                currency: pick(['usd', 'jpy', 'x']),
                paymentUrl: pick([null, 'https://pay.example/?a=b&c']),
                card: pick([null, { brand: 'visa', last4: '4242' }]),
                reason: pick([null, 'card_declined', '']),
                needsAuthentication: next() < 0.5,
              },
          },
          suppressions: { reasons: () => pick([[], [], [], ['unsubscribed'], ['bounced'], ['complained']]) },
          database: lockOf(next),
          email: { isEnabled: immediate(next() < 0.9), send: undefined },
          logger: logger(),
        },
        0.03,
      );
      return {
        dependencies,
        delays,
        parameters: { sendNotices: [], notify: [new Date(NOW + pick([0, 0, 1]))] }[method],
        prepare: () => Object.assign(env, settings, { BILLING_STARTS_AT: startsAt }),
      };
    },
    { startsAt: NOW, normalize: withoutHash, reached: { notify: ['broken'] } },
  );

  compareServices(
    'StorageOfferEmailService',
    OriginalOfferEmail,
    StorageOfferEmailService,
    (random) => {
      const { pick, list, next } = random;
      const allowance = () => ({
        freeGigabytes: pick([null, 0, 5]),
        requiresSubscription: next() < 0.5,
        keepMinimum: next() < 0.5,
      });
      const credit = { megabyteMonths: '5000', requiresSubscription: false, keepMinimum: false, isCredit: true };
      const { dependencies, delays } = unreliable(random, {
        database: lockOf(next),
        offers: {
          dueEmails: list(4, (index) => ({ id: `c${index}`, emailAttempts: pick([0, 1, 2, 3, 4]) })),
          emailRecipient: () =>
            next() < 0.85
              ? {
                  userId: pick(IDS),
                  email: pick(EMAILS),
                  disabled: next() < 0.2,
                  emailTemplate: pick([null, 'general', 'beta']),
                  id: pick(IDS),
                  ...pick([allowance(), { ...credit, freeGigabytes: pick([0.5, 5]) }]),
                  endsAt: pick([null, ...DATES]),
                }
              : undefined,
          recordEmailAttempt: undefined,
        },
        notifications: { send: () => pick([undefined, 'queued', 'skipped', 'failed', 'failed']) },
      });
      return { dependencies, delays, parameters: [] };
    },
    {
      startsAt: NOW,
      // An absent template and null both mean no email. The original passes a column of the credit that nothing reads.
      normalize: ({ outcome, log }) => ({
        outcome,
        log: log.map((entry) => {
          if (!Array.isArray(entry)) {
            return entry;
          }
          const sent = entry.at(-1) === null ? entry.slice(0, -1) : entry;
          return sent.map((value) => {
            const { megabyteMonths: _, ...grant } = value ?? {};
            return value?.isCredit ? grant : value;
          });
        }),
      }),
      reached: { sendDue: ['broken'] },
    },
  );

  compareServices(
    'BillingUsageJobService',
    OriginalUsageJob,
    BillingUsageJobService,
    (random) => {
      const { next, pick } = random;
      const { dependencies, delays } = unreliable(
        random,
        {
          usage: { runJobs: undefined },
          provider: { isEnabled: immediate(next() < 0.8) },
          database: lockOf(next),
          customers: { clearStaleConfirmedIps: pick([undefined, 3]) },
        },
        0.2,
      );
      return { dependencies, delays, parameters: [] };
    },
    { startsAt: NOW },
  );

  compareServices('TicketCleanupService', OriginalCleanup, TicketCleanupService, (random) => ({
    ...unreliable(random, { tickets: { deleteExpired: undefined } }, 0.3),
    parameters: [],
  }));

  compareServices('EmailSchedulerService', OriginalScheduler, EmailSchedulerService, (random) => ({
    ...unreliable(random, { email: { runDueCampaigns: undefined } }, 0.3),
    parameters: [],
  }));
});
