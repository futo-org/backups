import { jest } from '@jest/globals';
import { sql } from 'kysely';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { headerOf, startCapture } from '../../js/capture.mjs';
import { stopDate } from '../../js/clock.mjs';
import { setLogSink } from '../../js/glue.mjs';
import { portrait, settle } from '../../js/outcome.mjs';
import { dumpTables, makeRepeatable, openDatabase } from '../../js/postgres.mjs';
import { randomSource } from '../../js/random.mjs';

const PROGRAMS = Array.from({ length: Number(process.env.SERVICE_PROGRAMS ?? 6) }, (_, index) => index + 1);
const STEPS = 90;
const PATIENCE = 10_000;
const REAL_NOW = Date.now();
const START = Date.UTC(2026, 2, 10, 9, 30);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NATIVE_HTTP = 'TESTBRIDGE_NATIVE_HTTP';
const LOCKS = { backupOverdue: 4242, billingNotices: 1984, offerEmails: 1985, accountDeletion: 2026, usageJob: 621 };

const capture = await startCapture();
// The settings of the email client are read once, when its module is loaded.
Object.assign(process.env, {
  RESEND_API_KEY: 're_key',
  RESEND_API_URL: capture.origin,
  RESEND_MIN_REQUEST_INTERVAL_MS: '0',
  RADOS_ACCESS_KEY_ID_EU_1: 'one',
  RADOS_SECRET_ACCESS_KEY_EU_1: 'secret',
  RADOS_ACCESS_KEY_ID_EU_2: 'two',
  RADOS_SECRET_ACCESS_KEY_EU_2: 'secret',
});
const fromApi = createRequire(path.join(process.cwd(), 'package.json'));
const common = path.resolve(path.dirname(fromApi.resolve('@common/server/jwt')), '..');
const { env } = await import('@oracle/env.ts');

const TOPOLOGY = {
  schema_version: 1,
  default_site: 'eu',
  sites: [
    {
      ...{ code: 'eu', display_name: 'Europe', rest_url: 'https://rest.example', default_cluster: 'eu-1' },
      clusters: ['eu-1', 'eu-2'].map((code) => ({
        ...{ code, display_name: code, active: code === 'eu-1', rgw_admin_endpoint: capture.origin },
      })),
    },
  ],
};

const REPOSITORIES = {
  accounts: ['billingAccount', 'BillingAccountRepository'],
  audience: ['emailAudience', 'EmailAudienceRepository'],
  connectionMetrics: ['connectionMetrics', 'ConnectionMetricsRepository'],
  credits: ['storageCredit', 'StorageCreditRepository'],
  customers: ['billingCustomer', 'BillingCustomerRepository'],
  entitlements: ['billingEntitlement', 'BillingEntitlementRepository'],
  groups: ['testingGroup', 'TestingGroupRepository'],
  meter: ['meter', 'MeterRepository'],
  notices: ['billingNotice', 'BillingNoticeRepository'],
  offers: ['storageOffer', 'StorageOfferRepository'],
  repositories: ['repository', 'RepositoryRepository'],
  schedules: ['repositorySchedule', 'RepositoryScheduleRepository'],
  subscriptions: ['billingSubscription', 'BillingSubscriptionRepository'],
  suppressions: ['emailSuppression', 'EmailSuppressionRepository'],
  usage: ['billingUsage', 'BillingUsageRepository'],
  users: ['user', 'UserRepository'],
};

const SERVICES = {
  billing: [
    'billing',
    'BillingService',
    [...['accounts', 'customers', 'subscriptions', 'usage', 'provider', 'users', 'entitlements', 'credits'], 'logger'],
  ],
  grantEmails: [
    'storageGrantEmail',
    'StorageGrantEmailService',
    ['billing', 'users', 'groups', 'email', 'suppressions', 'logger'],
  ],
  accountDeletion: [
    'worker/accountDeletion',
    'AccountDeletionService',
    ['logger', 'database', 'users', 'repositories', 'fleet'],
  ],
  backupOverdue: [
    'worker/backupOverdue',
    'BackupOverdueService',
    ['schedules', 'suppressions', 'database', 'email', 'logger'],
  ],
  billingNotices: [
    'worker/billingNotice',
    'BillingNoticeService',
    [
      ...['credits', 'notices', 'audience', 'accounts', 'billing', 'subscriptions', 'provider', 'suppressions'],
      ...['database', 'email', 'logger'],
    ],
  ],
  offerEmails: ['worker/storageOfferEmail', 'StorageOfferEmailService', ['database', 'offers', 'grantEmails']],
  storageGauges: [
    'worker/metrics',
    'MetricsService',
    ['logger', 'fleet', 'meter', 'repositories', 'connectionMetrics', 'metricService'],
  ],
  usageJob: ['worker/billingUsageJob', 'BillingUsageJobService', ['usageRuns', 'provider', 'database', 'customers']],
};

const JOBS = {
  accountDeletion: 'run',
  backupOverdue: 'checkSchedules',
  billingNotices: 'sendNotices',
  offerEmails: 'sendDue',
  storageGauges: 'sync',
  usageJob: 'runDailyJobs',
};
// The jobs that read a table before they do anything else.
const READING_JOBS = ['accountDeletion', 'backupOverdue', 'billingNotices', 'offerEmails'];

const id = (kind, index) => `${kind}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const range = (length) => Array.from({ length }, (_, index) => index);
const USERS = range(8);
const REPOSITORY_COUNT = 14;
const OFFER = id('d', 0);

const load = async (isOriginal, kind, [file, name]) => {
  const suffix = kind === 'services' ? 'service' : 'repository';
  const module = isOriginal
    ? await import(`@oracle/${kind}/${file}.${suffix}.ts`)
    : await import(`src/${kind}/${file}.${suffix}.js`);
  return module[name];
};

const TIME = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)/g;
const repeatable = (value) =>
  JSON.parse(
    // `ResendError` is not exported and the driver has the other class, so the bridge makes plain errors of them.
    JSON.stringify(value, (key, item) =>
      key === 'class' ? (item.name ?? item).replace(/ResendError|PostgresError/, 'Error') : item,
    )
      .replaceAll(/(<!DOCTYPE [^>]*>\s*<!--)[0-9a-z]{1,7}(?=-->)/g, '$1hash')
      .replaceAll(TIME, (time) => (Math.abs(Date.parse(time) - REAL_NOW) < DAY ? 'server time' : time)),
  );

const buildLane = async (isOriginal) => {
  const { db, name, drop } = await openDatabase();
  const log = [];
  const record =
    (label) =>
    (...parameters) =>
      void log.push([label, portrait(parameters)]);
  const logger = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((level) => [level, record(level)]));
  const provider = {
    name: 'stripe',
    isEnabled: () => true,
    getCurrentPrice: async () => ({ perTerabyteMonth: '500', currency: 'usd' }),
    getPaymentFailure: async (subscription) => {
      if (subscription === 'sub_1') {
        throw new Error('provider is unreachable');
      }
      return {
        ...{ amountDue: 4200, currency: 'usd', paymentUrl: 'https://pay.example', reason: 'card_declined' },
        ...{ card: { brand: 'visa', last4: '4242' }, needsAuthentication: false },
      };
    },
  };
  const lane = {
    ...{ db, log, logger, provider },
    metricService: { getGauge: (gauge) => ({ record: record(gauge) }) },
    usageRuns: { runJobs: async (now) => void log.push(['runJobs', now]) },
  };
  env.POSTGRES_DATABASE = name;
  const database = await load(isOriginal, 'repositories', ['database', 'DatabaseRepository']);
  lane.database = new database(isOriginal ? db : name, logger);
  for (const [key, source] of Object.entries(REPOSITORIES)) {
    const Repository = await load(isOriginal, 'repositories', source);
    lane[key] = new Repository(isOriginal ? db : name);
  }
  const Topology = await load(isOriginal, 'repositories', ['topology', 'TopologyRepository']);
  const Fleet = await load(isOriginal, 'repositories', ['rgwFleet', 'RgwFleetRepository']);
  const topology = new Topology();
  topology.load(TOPOLOGY);
  lane.fleet = new Fleet(topology);
  const { EmailRepository } = await import(`${isOriginal ? '@ts-original' : ''}${common}/email/email.repository.js`);
  lane.email = new EmailRepository(logger);
  for (const [key, source] of Object.entries(SERVICES)) {
    const Service = await load(isOriginal, 'services', source);
    lane[key] = new Service(...source[2].map((dependency) => lane[dependency]));
  }
  await makeRepeatable(db);
  lane.isOriginal = isOriginal;
  lane.drop = async () => {
    await lane.database.shutdown();
    await drop();
  };
  return lane;
};

const seed = async (db) => {
  const user = (index) => ({
    id: id('a', index),
    sub: `sub-${index}`,
    name: `N${index}`,
    email: `user${index}@futo.org`,
  });
  await db
    .insertInto('users')
    .values(USERS.map((index) => ({ ...user(index), createdAt: new Date(Date.now() - index * HOUR) })))
    .execute();
  await db
    .insertInto('connections')
    .values(
      USERS.map((index) => ({
        ...{ id: id('b', index), userId: id('a', index), type: index % 2 ? 'restic' : 'immich' },
        ...{ name: `Connection ${index}`, clientName: `c${index}` },
      })),
    )
    .execute();
  await db
    .insertInto('repositories')
    .values(
      range(REPOSITORY_COUNT).map((index) => ({
        ...{ id: id('e', index), userId: id('a', index % 7), connectionId: id('b', index % 7), name: `r${index}` },
        ...{ worm: false, siteCode: 'eu', storageClusterCode: ['eu-1', 'eu-1', 'eu-2'][index % 3] },
      })),
    )
    .execute();
  await db
    .insertInto('connectionMetrics')
    .values(
      USERS.map((index) => ({
        ...{ connectionId: id('b', index), sizeBytes: index * 4e11, objectCount: 1, billableBytes: index * 4e11 },
        repositoryCount: index % 3,
      })),
    )
    .execute();
  await db
    .insertInto('storageOffers')
    .values({
      ...{ id: OFFER, name: 'Friends', roleIds: ['1'], discordUserIds: [], freeGigabytes: 500, createdBy: 'staff' },
      ...{ requiresSubscription: false, keepMinimum: false, emailTemplate: 'generic' },
    })
    .execute();
  await db
    .insertInto('billingCustomers')
    .values(
      [0, 1, 2, 3].map((index) => ({
        ...{ id: id('c', index), userId: id('a', index), provider: 'stripe', providerCustomerId: `cus_${index}` },
      })),
    )
    .execute();
};

const changes = ({ next, pick }) => {
  const at = (days) => new Date(Date.now() + days * DAY);
  const ignored = (query) => query.execute().catch(() => {});
  const upsert = (db, table, key, row) =>
    ignored(
      db
        .insertInto(table)
        .values(row)
        .onConflict((conflict) => conflict.column(key).doUpdateSet(row)),
    );
  return {
    schedule: () => {
      const repositoryId = id('e', pick(range(REPOSITORY_COUNT)));
      const cron = pick(['0 2 * * *', '*/15 * * * *', '30 9 * * 2']);
      const timezone = pick(['UTC', 'Europe/Paris', 'America/New_York']);
      const schedule = {
        ...{ repositoryId, schedules: sql`${JSON.stringify([{ cron, timezone }])}::text::jsonb`, paused: next() < 0.1 },
        ...{ graceSeconds: pick([0, 600]), updatedAt: at(-pick([3, 9])), overdueSince: null, overdueNotifiedAt: null },
      };
      const metrics = {
        ...{ id: repositoryId, sizeBytes: 5, lastStarted: pick([null, at(-1), at(-5)]), lastBackupDuration: 3 },
        ...{ lastBackupStatus: pick([null, 'complete', 'failed', 'incomplete']), lastBackup: pick([null, at(-1)]) },
        lastSuccessfulBackup: pick([null, at(-2), at(-4)]),
      };
      const attempts = range(pick([0, 1, 3])).map(() => ({
        ...{ repositoryId, backupStatus: pick(['failed', 'skipped']), createdAt: at(-1) },
      }));
      return async ({ db }) => {
        await upsert(db, 'repositorySchedules', 'repositoryId', schedule);
        await upsert(db, 'repositoryMetrics', 'id', metrics);
        if (attempts.length > 0) {
          await ignored(db.insertInto('repositoryMetricsHistory').values(attempts));
        }
      };
    },
    preferences: () => {
      const row = {
        ...{ onSuccess: false, onWarning: true, onFailure: true, frequency: 'every' },
        ...{ onOverdue: next() < 0.6, overdueGraceHours: pick([1, 24, 100]) },
      };
      const index = pick(USERS);
      return next() < 0.5
        ? ({ db }) => upsert(db, 'backupNotificationPreferences', 'userId', { userId: id('a', index), ...row })
        : ({ db }) =>
            upsert(db, 'connectionBackupNotificationPreferences', 'connectionId', {
              connectionId: id('b', index),
              ...row,
            });
    },
    suppression: () => {
      const row = { email: `user${pick(USERS)}@futo.org`, reason: pick(['bounced', 'complained', 'unsubscribed']) };
      const isAdding = next() < 0.4;
      return ({ db }) =>
        ignored(
          isAdding
            ? db.insertInto('emailSuppressions').values({ ...row, createdBy: 'staff' })
            : db.deleteFrom('emailSuppressions').where('email', '=', row.email),
        );
    },
    deletion: () => {
      const change = { deletionRequestedAt: at(-pick([0, 1, 2, 9])), disabled: true };
      const userId = id('a', pick(USERS));
      return ({ db }) => ignored(db.updateTable('users').set(change).where('id', '=', userId));
    },
    cluster: () => {
      const repositoryId = id('e', pick(range(REPOSITORY_COUNT)));
      const change = { storageClusterCode: pick(['eu-1', 'eu-2', 'gone']) };
      return ({ db }) => ignored(db.updateTable('repositories').set(change).where('id', '=', repositoryId));
    },
    claim: () => {
      const index = pick(USERS);
      const entitlementId = id('9', Math.floor(next() * 1e9));
      const grant = {
        ...{ id: entitlementId, userId: id('a', index), freeGigabytes: 500, requiresSubscription: next() < 0.4 },
        ...{ keepMinimum: false, endsAt: pick([null, at(4), at(0.001)]), reason: 'offer', createdBy: 'staff' },
        createdAt: at(-1),
      };
      const claim = {
        ...{ entitlementId, offerId: OFFER, userId: id('a', index), discordUserId: `${index}`, claimedAt: at(-1) },
        ...{
          emailDueAt: at(-pick([0, 1])),
          emailTemplate: pick([null, 'thank_you']),
          emailAttempts: pick([0, 1, 3, 4]),
        },
      };
      return async ({ db }) => {
        await ignored(db.insertInto('billingEntitlements').values(grant));
        await ignored(db.insertInto('storageOfferClaims').values(claim));
      };
    },
    credit: () => {
      const index = pick(USERS);
      const userId = id('a', index);
      const creditId = id('7', Math.floor(next() * 1e9));
      const credit = {
        ...{ id: creditId, userId, source: 'offer', reference: creditId, reason: 'offer', createdBy: 'staff' },
        ...{ megabyteMonths: pick([5000, 500_000, 2_000_000]), createdAt: at(-pick([1, 9])) },
        ...{ endsAt: pick([null, at(4), at(0.001), at(40)]), revokedAt: pick([null, null, null, at(-0.5)]) },
      };
      const claim = {
        ...{ creditId, offerId: OFFER, userId, discordUserId: `credit ${index}`, claimedAt: at(-1) },
        ...{ emailDueAt: at(-pick([0, 1])), emailTemplate: pick([null, 'generic']), emailAttempts: pick([0, 4]) },
      };
      const meterDay = {
        ...{ userId, day: new Date(Math.floor(Date.now() / DAY) * DAY - pick([0, 1, 3]) * DAY), userIds: [userId] },
        ...{ periodStart: at(-20), periodEnd: at(pick([-1, 3, 11])), anchorDay: 5, usageRecordId: null },
        ...{ byteDays: pick(['0', '9007199254740993']), required: 500_000, funded: pick([0, 500_000]) },
      };
      return async ({ db }) => {
        await ignored(db.insertInto('storageCredits').values(credit));
        await ignored(db.insertInto('storageOfferClaims').values(claim));
        await ignored(db.insertInto('storageCreditDays').values(meterDay));
      };
    },
    subscription: () => {
      const index = pick([0, 1, 2, 3]);
      const status = pick(['active', 'active', 'inactive']);
      const row = {
        ...{ id: id('8', index), billingCustomerId: id('c', index), provider: 'stripe', route: 'self_managed', status },
        ...{ providerSubscriptionId: `sub_${index}`, providerPriceId: 'price_1', currency: 'usd', startedAt: at(-40) },
        ...{ currentPeriodStart: at(-10), currentPeriodEnd: at(20), cancelAt: pick([null, at(5)]), syncedAt: at(0) },
        ...{ endedAt: pick([null, null, at(-1)]), inactiveReason: pick([null, 'payment_failed', 'cancelled']) },
        paymentFailedAt: pick([null, null, at(-3)]),
      };
      return ({ db }) => upsert(db, 'billingSubscriptions', 'id', row);
    },
  };
};

const answers = (random) => {
  const { next, pick } = random;
  return (request) => {
    if (request.url.startsWith('/emails')) {
      return pick([
        ...Array.from({ length: 6 }, () => ({ body: { id: 'queued' } })),
        { status: 422, body: { message: 'refused' } },
        { status: 500, body: 'down' },
        { status: 429, headers: { 'retry-after': '0' }, body: {} },
        { body: { id: 5 } },
      ]);
    }
    if (request.method === 'DELETE') {
      return pick([{}, {}, {}, { status: 404 }, { status: 403, body: { Code: 'AccessDenied' } }]);
    }
    const usage = (index) => ({
      'rgw.main': { num_objects: index, size_actual: index * 1e9 + Math.floor(next() * 1e6) },
    });
    const buckets = range(REPOSITORY_COUNT + 1).filter(() => next() < 0.5);
    return next() < 0.15
      ? { status: 403, body: { Code: 'AccessDenied' } }
      : { body: buckets.map((index) => ({ bucket: id('e', index), ...(next() < 0.9 && { usage: usage(index) }) })) };
  };
};

const waitUntilBlocked = async (db, work) => {
  let isFinished = false;
  void work.then(() => (isFinished = true));
  while (!isFinished) {
    const { rows } = await sql`select 1 from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`.execute(db);
    if (rows.length > 0) {
      return;
    }
  }
  throw new Error('the job never waited for the locked tables');
};

const run = async (lane, job, mode) => {
  const start = () => settle(() => lane[job][JOBS[job]]());
  if (mode === 'locked') {
    return await lane.db.connection().execute(async (connection) => {
      await sql`select pg_advisory_lock(${LOCKS[job]})`.execute(connection);
      const outcome = await start();
      await sql`select pg_advisory_unlock(${LOCKS[job]})`.execute(connection);
      return outcome;
    });
  }
  if (mode === 'overlapping') {
    let first;
    const second = await lane.db.transaction().execute(async (transaction) => {
      await sql`lock table users, "storageOfferClaims" in access exclusive mode`.execute(transaction);
      first = start();
      await waitUntilBlocked(lane.db, first);
      const outcome = await Promise.race([start(), sleep(PATIENCE, 'still running', { ref: false })]);
      expect(outcome).toEqual({ returned: undefined });
      expect(capture.requests).toEqual([]);
      return outcome;
    });
    return [await first, second];
  }
  return await start();
};

const heldLocks = async (db) => {
  const { rows } = await sql`select 1 from pg_locks where locktype = 'advisory'
    and database = (select oid from pg_database where datname = current_database())`.execute(db);
  return rows.length;
};

describe('jobs of the worker on PostgreSQL, Resend and RadosGW', () => {
  const lanes = [];
  let tables;
  const seen = { requests: new Set(), outcomes: new Set() };

  beforeAll(async () => {
    Object.assign(env, { WEB_BASE_URL: 'https://futo.example', BILLING_RETURN_URL: '' });
    lanes.push(await buildLane(true), await buildLane(false));
    // The email client of the bridge logs to the host.
    setLogSink((level, _, message, fields) => lanes[1].log.push([level, portrait([fields.err ?? fields, message])]));
    const { rows } = await sql`select tablename as name from pg_tables where schemaname = 'public'
      and tablename not like 'kysely%' order by 1`.execute(lanes[0].db);
    tables = rows.map(({ name }) => name);
  }, 120_000);

  afterAll(async () => {
    jest.useRealTimers();
    await Promise.all(lanes.map(({ drop }) => drop()));
    await capture.close();
  });

  it('runs other classes than the original', () => {
    for (const job of Object.keys(JOBS)) {
      expect(lanes[1][job].constructor).not.toBe(lanes[0][job].constructor);
    }
  });

  it.each(PROGRAMS)(
    'write, send, log and measure like the original in the random program %i',
    async (program) => {
      // The email client never sends before the slot it gave to an earlier request, so time only moves forward.
      stopDate(START + program * 365 * DAY);
      env.BILLING_STARTS_AT = new Date(Date.now() + (program % 3 === 0 ? -10 : 10) * DAY);
      for (const { db } of lanes) {
        await sql`truncate ${sql.join(tables.map((name) => sql.table(name)))} cascade`.execute(db);
        await sql`alter sequence parity restart`.execute(db);
        await seed(db);
      }
      const random = randomSource(program);
      const { next, pick } = random;
      const steps = changes(random);
      const names = [...Object.keys(steps), 'schedule', 'claim', 'credit', 'credit', 'deletion'];
      for (let step = 0; step < STEPS; step++) {
        if (next() < 0.6) {
          const change = steps[pick(names)]();
          for (const lane of lanes) {
            await change(lane);
          }
          continue;
        }
        const job = pick(Object.keys(JOBS));
        const modes = ['alone', 'alone', ...(LOCKS[job] ? ['locked'] : [])];
        const mode = pick([...modes, ...(READING_JOBS.includes(job) ? ['overlapping'] : [])]);
        const now = Date.now();
        const results = [];
        for (const lane of lanes) {
          jest.setSystemTime(now);
          capture.requests.length = 0;
          lane.log.length = 0;
          capture.respond = answers(randomSource(program * 1000 + step));
          if (!lane.isOriginal) {
            process.env[NATIVE_HTTP] = '1';
          }
          const outcome = await run(lane, job, mode);
          delete process.env[NATIVE_HTTP];
          expect(await heldLocks(lane.db)).toBe(0);
          const requests = capture.requests.map((request) => ({ ...request, headers: request.headers.toSorted() }));
          if (mode === 'locked') {
            expect([requests, lane.log]).toEqual([[], []]);
          }
          results.push(repeatable({ outcome, log: lane.log, requests, tables: await dumpTables(lane.db, tables) }));
          for (const request of requests) {
            seen.requests.add(`${job} ${request.method} ${headerOf(request, 'idempotency-key')?.split('/')[0]}`);
          }
        }
        const [expected, actual] = results;
        expect([step, job, mode, actual]).toStrictEqual([step, job, mode, expected]);
        for (const [level, parameters] of expected.log) {
          const message = parameters.at?.(-1);
          seen.outcomes.add(`${job} ${mode} ${level} ${typeof message === 'string' ? message.split(' ')[0] : ''}`);
        }
        jest.setSystemTime(now + pick([0, 1000, HOUR, DAY]));
      }
    },
    300_000,
  );

  it('reached every service that the jobs talk to', () => {
    const requests = [
      'accountDeletion DELETE undefined',
      'backupOverdue POST backup-overdue',
      'billingNotices POST billing-notice',
      'offerEmails POST storage-grant',
      'storageGauges GET undefined',
    ];
    expect(requests.filter((request) => !seen.requests.has(request))).toEqual([]);
    const outcomes = [
      'accountDeletion alone info Deleted',
      'accountDeletion alone error Failed',
      'accountDeletion overlapping info Deleted',
      'backupOverdue alone error Failed',
      'billingNotices alone error Failed',
      'offerEmails alone error Failed',
      'offerEmails overlapping info Storage',
    ];
    expect(outcomes.filter((outcome) => !seen.outcomes.has(outcome))).toEqual([]);
  });
});
