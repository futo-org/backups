import { jest } from '@jest/globals';
import { env } from '@oracle/env.ts';
import { InvalidProviderEventError as OriginalInvalidEvent } from '@oracle/repositories/billingProvider.repository.ts';
import { sql } from 'kysely';
import { setTimeout as pause } from 'node:timers/promises';
import { InvalidProviderEventError } from 'src/repositories/billingProvider.repository.js';
import { stopDate } from '../../js/clock.mjs';
import { portrait } from '../../js/outcome.mjs';
import { dumpTables, makeRepeatable, openDatabase } from '../../js/postgres.mjs';
import { randomSource } from '../../js/random.mjs';

const STEPS = 700;
const PROGRAMS = Array.from({ length: Number(process.env.SERVICE_PROGRAMS ?? 8) }, (_, index) => index + 1);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const REAL_NOW = Date.now();
const START = Date.UTC(2026, 2, 10, 9, 30);

const REPOSITORIES = {
  allowlist: ['userAllowlist', 'UserAllowlistRepository'],
  announcements: ['announcement', 'AnnouncementRepository'],
  audience: ['emailAudience', 'EmailAudienceRepository'],
  accounts: ['billingAccount', 'BillingAccountRepository'],
  backedUp: ['betaInvites', 'BetaInvitesRepository'],
  billingMetrics: ['billingMetrics', 'BillingMetricsRepository'],
  campaigns: ['emailCampaign', 'EmailCampaignRepository'],
  connectionMetrics: ['connectionMetrics', 'ConnectionMetricsRepository'],
  connections: ['connection', 'ConnectionRepository'],
  credits: ['storageCredit', 'StorageCreditRepository'],
  customers: ['billingCustomer', 'BillingCustomerRepository'],
  dashboard: ['billingDashboard', 'BillingDashboardRepository'],
  database: ['database', 'DatabaseRepository'],
  discordLinks: ['discordLink', 'DiscordLinkRepository'],
  entitlements: ['billingEntitlement', 'BillingEntitlementRepository'],
  featureFlags: ['featureFlag', 'FeatureFlagRepository'],
  groups: ['testingGroup', 'TestingGroupRepository'],
  inviteCodes: ['inviteCode', 'InviteCodeRepository'],
  invites: ['discordInvite', 'DiscordInviteRepository'],
  meter: ['meter', 'MeterRepository'],
  notices: ['billingNotice', 'BillingNoticeRepository'],
  offers: ['storageOffer', 'StorageOfferRepository'],
  repositories: ['repository', 'RepositoryRepository'],
  schedules: ['repositorySchedule', 'RepositoryScheduleRepository'],
  sessions: ['session', 'SessionRepository'],
  settings: ['settings', 'SettingsRepository'],
  subscriptions: ['billingSubscription', 'BillingSubscriptionRepository'],
  suppressions: ['emailSuppression', 'EmailSuppressionRepository'],
  tickets: ['ticket', 'TicketRepository'],
  usage: ['billingUsage', 'BillingUsageRepository'],
  users: ['user', 'UserRepository'],
};

const SERVICES = {
  allowlist: ['admin/allowlist', 'AllowlistService', ['allowlist', 'email', 'logger']],
  announcements: ['admin/announcement', 'AnnouncementService', ['announcements', 'groups', 'logger']],
  discordInvites: ['admin/discordInvite', 'DiscordInviteService', ['invites', 'bot', 'logger']],
  features: ['admin/features', 'FeaturesService', ['logger', 'wideContext', 'featureFlags', 'groups']],
  inviteCodes: ['admin/inviteCode', 'InviteCodeService', ['inviteCodes']],
  sessions: ['admin/session', 'SessionService', ['sessions']],
  settings: ['admin/settings', 'SettingsService', ['settings', 'topology']],
  stats: ['admin/stats', 'StatsService', ['users', 'repositories']],
  email: ['email', 'EmailService', ['campaigns', 'audience', 'suppressions', 'email', 'logger']],
  billing: [
    'billing',
    'BillingService',
    [...['accounts', 'customers', 'subscriptions', 'usage', 'provider', 'users', 'entitlements', 'credits'], 'logger'],
  ],
  billingSubscriptions: [
    'billingSubscription',
    'BillingSubscriptionService',
    ['$billing', 'customers', 'subscriptions', 'provider', 'database', 'users', 'logger'],
  ],
  billingUsage: [
    'billingUsage',
    'BillingUsageService',
    [
      ...['$billing', '$billingSubscriptions', 'subscriptions', 'usage', 'provider', 'entitlements', 'credits'],
      ...['audience', 'logger'],
    ],
  ],
  grantEmails: [
    'storageGrantEmail',
    'StorageGrantEmailService',
    ['$billing', 'users', 'groups', 'email', 'suppressions', 'logger'],
  ],
  offers: ['storageOffer', 'StorageOfferService', ['offers', 'accounts', '$billing', 'logger']],
  testingGroups: [
    'admin/testingGroup',
    'TestingGroupService',
    ['groups', 'suppressions', 'email', 'logger', 'wideContext'],
  ],
  billingAdmin: [
    'admin/billingAdmin',
    'BillingAdminService',
    ['$billing', 'customers', 'subscriptions', 'provider', '$billingSubscriptions'],
  ],
  billingEntitlements: [
    'admin/billingEntitlement',
    'BillingEntitlementService',
    ['$billing', '$grantEmails', 'entitlements', 'credits', 'users', 'logger'],
  ],
  billingDashboard: ['admin/billingDashboard', 'BillingDashboardService', ['dashboard', '$billing', 'provider']],
  staffUsers: [
    'admin/user',
    'UserService',
    ['users', 'sessions', 'discordLinks', 'accounts', '$billingAdmin', 'clerk'],
  ],
  staffRepositories: [
    'admin/repository',
    'RepositoryService',
    ['repositories', 'users', 'connections', 'resticJwt', 'topology'],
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
  betaInvites: ['worker/betaInvites', 'BetaInvitesService', ['logger', 'backedUp', 'metricService']],
  billingGauges: [
    'worker/billingMetrics',
    'BillingMetricsService',
    ['logger', 'subscriptions', 'entitlements', 'provider', 'billingMetrics', '$billing', 'metricService'],
  ],
  billingNotices: [
    'worker/billingNotice',
    'BillingNoticeService',
    [
      ...['credits', 'notices', 'audience', 'accounts', '$billing', 'subscriptions', 'provider', 'suppressions'],
      ...['database', 'email', 'logger'],
    ],
  ],
  usageJob: [
    'worker/billingUsageJob',
    'BillingUsageJobService',
    ['$billingUsage', 'provider', 'database', 'customers'],
  ],
  emailScheduler: ['worker/emailScheduler', 'EmailSchedulerService', ['$email']],
  inviteGauges: [
    'worker/inviteMetrics',
    'InviteMetricsService',
    ['logger', 'allowlist', 'inviteCodes', 'metricService'],
  ],
  storageGauges: [
    'worker/metrics',
    'MetricsService',
    ['logger', 'fleet', 'meter', 'repositories', 'connectionMetrics', 'metricService'],
  ],
  offerEmails: ['worker/storageOfferEmail', 'StorageOfferEmailService', ['database', 'offers', '$grantEmails']],
  ticketCleanup: ['worker/ticketCleanup', 'TicketCleanupService', ['tickets']],
};

const load = async (isOriginal) => {
  const importClass = async (kind, [file, name]) => {
    const module = isOriginal
      ? await import(`@oracle/${kind}/${file}.${kind === 'services' ? 'service' : 'repository'}.ts`)
      : await import(`src/${kind}/${file}.${kind === 'services' ? 'service' : 'repository'}.js`);
    return module[name];
  };
  const classes = { repositories: {}, services: {} };
  for (const kind of ['repositories', 'services']) {
    for (const [name, source] of Object.entries(kind === 'services' ? SERVICES : REPOSITORIES)) {
      classes[kind][name] = await importClass(kind, source);
    }
  }
  return classes;
};

const fixedId = (kind, index) => `${kind}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const pool = (kind, size) => Array.from({ length: size }, (_, index) => fixedId(kind, index));
const USERS = pool('a', 8);
const CONNECTIONS = pool('b', 10);
const GROUPS = pool('c', 3);
const BATCHES = pool('d', 3);
const NOBODY = fixedId('f', 99);
const EMAILS = USERS.map((_, index) => (index % 3 ? `user${index}@futo.org` : `User${index}@Example.com`));
const STRANGERS = ['new@futo.org', 'NEW@futo.org', 'Привет@пример.рф', 'user1@futo.org', 'b@c.io', 'z@c.io'];
const DISCORD_USERS = Array.from({ length: 6 }, (_, index) => `12345678901234567${index}`);
const ROLES = ['223456789012345678', '323456789012345678'];
const FLAGS = ['connection-restic', 'families', 'billing', 'unknown'];
const SUBSCRIPTIONS = ['sub_0', 'sub_1', 'sub_2', 'sub_3', 'sub_4'];
const INVOICES = Array.from({ length: 10 }, (_, index) => `in_${index}`);
const AUTH = { sub: 'staff-sub', email: 'staff@futo.org' };

const jsonb = (value) => sql`${JSON.stringify(value)}::text::jsonb`;

const seedUsers = (db) =>
  db
    .insertInto('users')
    .values(
      USERS.map((id, index) => ({
        ...{ id, sub: `sub-${index}`, name: ['Ada', '', "O'Brien"][index % 3] },
        ...{ email: EMAILS[index], disabled: index === 5, createdAt: new Date(START - index * HOUR) },
      })),
    )
    .onConflict((conflict) => conflict.doNothing())
    .execute();

const seedRows = async (db) => {
  await seedUsers(db);
  await db
    .insertInto('connections')
    .values(
      CONNECTIONS.map((id, index) => ({
        ...{ id, userId: USERS[index % 6], type: index % 2 ? 'restic' : 'immich' },
        ...{ name: `c${index}`, clientName: `c${index}` },
      })),
    )
    .execute();
  await db
    .insertInto('connectionMetrics')
    .values(
      CONNECTIONS.map((connectionId, index) => ({
        ...{ connectionId, sizeBytes: index * 3e11, objectCount: index, billableBytes: index * 4e11 },
        repositoryCount: 1,
      })),
    )
    .execute();
  await db
    .insertInto('repositories')
    .values(
      CONNECTIONS.map((connectionId, index) => ({
        ...{ id: fixedId('e', index), userId: USERS[index % 6], connectionId, name: `r${index}`, worm: false },
      })),
    )
    .execute();
  await db
    .insertInto('testingGroups')
    .values([
      { id: GROUPS[0], name: 'Alpha', stage: 'alpha', flags: [] },
      { id: GROUPS[1], name: 'Billing', stage: null, flags: ['billing', 'gone'] },
      { id: GROUPS[2], name: 'Beta', stage: 'beta', flags: ['families'] },
    ])
    .execute();
  await db
    .insertInto('discordInviteBatches')
    .values(
      BATCHES.map((id, index) => ({
        ...{ id, guildId: '1', channelId: `2${index}`, messageId: index ? `3${index}` : null, maxClaims: 3 },
        createdByDiscordUserId: '4',
      })),
    )
    .execute();
  await db
    .insertInto('discordLinks')
    .values(
      DISCORD_USERS.slice(0, 5).map((discordUserId, index) => ({
        ...{ discordUserId, userId: USERS[index + 1], discordUsername: `d${index}` },
      })),
    )
    .execute();
  await db
    .insertInto('billingAccounts')
    .values({ id: fixedId('9', 0), ownerId: USERS[0] })
    .execute();
  await db
    .insertInto('billingAccountMembers')
    .values([0, 1].map((index) => ({ billingAccountId: fixedId('9', 0), userId: USERS[index] })))
    .execute();
  await db
    .insertInto('billingAccountMemberHistory')
    .values([
      { userId: USERS[0], ownerId: USERS[0], joinedAt: new Date(START - 60 * DAY), leftAt: null },
      { userId: USERS[1], ownerId: USERS[0], joinedAt: new Date(START - 50 * DAY), leftAt: null },
      { userId: USERS[2], ownerId: USERS[0], joinedAt: new Date(START - 40 * DAY), leftAt: new Date(START - HOUR) },
      { userId: USERS[4], ownerId: USERS[3], joinedAt: new Date(START - 40 * DAY), leftAt: new Date(START - HOUR) },
    ])
    .execute();
  await db
    .insertInto('billingCustomers')
    .values(
      [0, 1, 2].map((index) => ({
        ...{ userId: USERS[[0, 3, 4][index]], provider: 'stripe', providerCustomerId: `cus_${index}` },
      })),
    )
    .execute();
  const hours = Array.from({ length: 24 * 8 }, (_, index) => index);
  for (const [index, connectionId] of CONNECTIONS.entries()) {
    await db
      .insertInto('repositoryMeterHistory')
      .values(
        hours.map((hour) => ({
          ...{ repositoryId: fixedId('e', index), userId: USERS[index % 6], connectionId },
          ...{ connectionType: index % 2 ? 'restic' : 'immich', objectCount: 10 * hour + index },
          ...{ sizeBytes: (index + 1) * 1e11 + hour * 1e9, storageClusterCode: 'local-dev' },
          timestamp: new Date(START - 4 * DAY + hour * HOUR),
        })),
      )
      .execute();
  }
};

/** What the payment provider knows, which the program changes in the same way for every lane. */
const providerState = () => ({ subscriptions: new Map(), invoices: new Map(), fails: false, enabled: true });

// The bridge leaves trailing arguments out when they are undefined.
const isDefined = (value) => value !== undefined;

const describeTime = (value) => {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Math.abs(time - REAL_NOW) < DAY ? 'server time' : value;
};

const ISO_TIME = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)/g;

// Svelte writes a hash of the content before it, and the original puts random tokens into that content.
const CONTENT_HASH = /(<!DOCTYPE .*?<!--)[0-9a-z]{1,7}(?=-->)/s;

/** Hides what the database clock and the random source of each side decide. */
const repeatable = (value, secrets) => {
  if (value instanceof Date) {
    return describeTime(value);
  }
  if (typeof value === 'string') {
    let text = value.replace(CONTENT_HASH, '$1hash').replaceAll(ISO_TIME, (time) => describeTime(time));
    for (const [secret, name] of secrets) {
      text = text.replaceAll(secret, name);
    }
    return text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => repeatable(item, secrets));
  }
  if (value?.constructor === Object) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, repeatable(item, secrets)]));
  }
  return value;
};

const readSecrets = async ({ db, batchKeys, secrets }) => {
  const { rows } = await sql`
    select "inviteCode" as secret, 'allowlist ' || id as name from "userAllowlist"
    union all select code, 'invite ' || id from "inviteCodes"
    union all select token, 'link ' || id from "testingGroupInviteLinks"
    union all select "leaseOwner", 'lease ' || id from "emailCampaigns" where "leaseOwner" is not null`.execute(db);
  for (const { secret, name } of rows) {
    secrets.set(secret, name);
  }
  return new Map([...secrets, ...batchKeys]);
};

const buildLane = async (isOriginal, isNative) => {
  const { db, name, drop } = await openDatabase();
  const log = [];
  const batchKeys = new Map();
  const record = (label, method, parameters) =>
    log.push([`${label}.${method}`, portrait(parameters.slice(0, parameters.findLastIndex(isDefined) + 1))]);
  const recorded = (label, methods) =>
    Object.fromEntries(
      Object.entries(methods).map(([method, answer]) => [
        method,
        typeof answer === 'function'
          ? (...parameters) => {
              record(label, method, parameters);
              return answer(...parameters);
            }
          : answer,
      ]),
    );
  const nothing = () => {};
  const logger = recorded('logger', { debug: nothing, info: nothing, warn: nothing, error: nothing });
  const state = providerState();
  const InvalidEvent = isOriginal ? OriginalInvalidEvent : InvalidProviderEventError;
  const answering =
    (answer) =>
    async (...parameters) => {
      if (state.fails) {
        throw new Error('provider is unreachable');
      }
      return await answer(...parameters);
    };
  const provider = {
    ...{ name: 'stripe', usageLimits: { maxEventAgeDays: 35 } },
    isEnabled: () => state.enabled,
    ...recorded('provider', {
      cancel: answering((id) => {
        const subscription = state.subscriptions.get(id);
        state.subscriptions.set(id, { ...subscription, cancelAt: subscription.currentPeriodEnd });
      }),
      reactivate: answering((id) => {
        state.subscriptions.set(id, { ...state.subscriptions.get(id), cancelAt: null });
      }),
      getCurrentPrice: answering((id) => ({ perTerabyteMonth: id === 'price_1' ? '6' : '5', currency: 'usd' })),
      getInvoice: answering((id) => {
        if (!state.invoices.has(id)) {
          throw new Error(`No such invoice: ${id}`);
        }
        return state.invoices.get(id);
      }),
      getPrice: answering((id) => ({ unitAmountDecimal: id === 'price_1' ? '0.0006' : '0.0005', currency: 'usd' })),
      getSubscription: answering((id) => state.subscriptions.get(id) ?? null),
      parseEvent: (body, { signature }) => {
        if (signature !== 'valid') {
          throw new InvalidEvent('no signature');
        }
        const event = JSON.parse(body.toString());
        return { ...event, occurredAt: new Date(event.occurredAt) };
      },
      reportUsage: answering(nothing),
      getCustomerDashboardUrl: (id) => `https://provider.example/customers/${id}`,
      getRecentInvoices: answering((id) =>
        [...state.invoices.values()].filter(({ providerSubscriptionId }) => providerSubscriptionId === id),
      ),
      cancelNowAndInvoice: answering((id) => {
        const subscription = state.subscriptions.get(id);
        const ended = { status: 'inactive', inactiveReason: 'cancelled', endedAt: new Date(Date.now()) };
        state.subscriptions.set(id, { ...subscription, ...ended });
      }),
      closeCheckout: answering(nothing),
      resendStatement: answering(nothing),
      getPaymentFailure: answering((id) =>
        id === 'sub_0'
          ? undefined
          : {
              ...{ amountDue: 4200, currency: 'usd', paymentUrl: 'https://pay.example' },
              ...{ card: { brand: 'visa', last4: '4242' }, reason: 'card_declined' },
              needsAuthentication: id === 'sub_1',
            },
      ),
    }),
  };
  const bot = {
    enabled: true,
    ...recorded('bot', {
      closeDrop: async (id) => {
        if (id === BATCHES[2]) {
          throw new Error('unknown message');
        }
      },
    }),
  };
  const email = recorded('email', {
    isEnabled: () => true,
    send: answering(nothing),
    sendBatch: async (messages, { idempotencyKey }) => {
      const [campaign, batchKey] = idempotencyKey.split('/');
      const earlier = [...batchKeys.values()].filter((name) => name.startsWith(campaign)).length;
      batchKeys.set(batchKey, batchKeys.get(batchKey) ?? `${campaign} batch ${earlier}`);
      if (state.fails) {
        throw new Error('provider is unreachable');
      }
      return messages.map(({ to }) => {
        const errorCode = to.startsWith('user2') ? 422 : to.startsWith('user4') ? 500 : 0;
        return { to, errorCode, message: errorCode ? 'refused' : `message for ${to}` };
      });
    },
  });
  const cluster = { code: 'eu-1', display_name: 'One', active: true };
  const site = {
    ...{ code: 'eu', display_name: 'Europe', description: '', rest_url: 'https://rest.example/base' },
    ...{ default_cluster: 'eu-1', clusters: [cluster] },
  };
  const topology = {
    ...{ hasSite: (code) => code === 'eu', hasCluster: (code) => code === 'eu-1' },
    ...{ getSite: () => site, getActiveCluster: () => cluster },
  };
  const wideContext = recorded('wideContext', { assignContext: nothing });
  const clerk = recorded('clerk', { isConfigured: () => state.enabled, deleteUser: answering(nothing) });
  const resticJwt = recorded('resticJwt', {
    isConfigured: () => state.enabled,
    sign: () => 'header.payload.signature',
  });
  const rgw = {
    async *getBucketStats() {
      const { rows } = await sql`select id from repositories order by id`.execute(db);
      const buckets = [...rows.slice(0, 6), { id: 'unknown' }, ...rows.slice(6)];
      for (const [index, { id }] of buckets.entries()) {
        if (state.fails && index === 4) {
          throw new Error('RGW is unreachable');
        }
        yield { bucket: id, bytes: (index + 1) * 1e9 + (Date.now() % 1e9), objects: index * 10 };
      }
    },
    ...recorded('rgw', {
      purgeBucket: async () => {
        if (state.fails) {
          throw new Error('RGW is unreachable');
        }
      },
    }),
  };
  const fleet = {
    clusters: () => [
      { siteCode: 'local-dev', clusterCode: 'local-dev', rgw },
      { siteCode: 'eu', clusterCode: 'eu-1', rgw },
    ],
  };
  const metricService = {
    getGauge: (gauge) => ({ record: recorded('gauge', { [gauge]: nothing })[gauge] }),
  };
  const dependencies = { bot, clerk, email, fleet, logger, metricService, provider, resticJwt, topology, wideContext };

  const classes = await load(isOriginal);
  // The advisory locks of a lane live in its own database, where the other lanes cannot hold them.
  env.POSTGRES_DATABASE = name;
  for (const [key, Repository] of Object.entries(classes.repositories)) {
    dependencies[key] = new Repository(isNative ? name : db, ...(key === 'database' ? [logger] : []));
  }
  const services = {};
  for (const [key, [, , names]] of Object.entries(SERVICES)) {
    const parameters = names.map((item) => (item.startsWith('$') ? services[item.slice(1)] : dependencies[item]));
    services[key] = new classes.services[key](...parameters);
  }
  await makeRepeatable(db);
  return {
    db,
    log,
    batchKeys,
    secrets: new Map(),
    services,
    state,
    isOriginal,
    drop: async () => {
      await dependencies.database.shutdown();
      await drop();
    },
  };
};

const readKnown = async (db) => {
  const ids = async (table, column = 'id') => {
    const { rows } = await sql`select ${sql.ref(column)} as id from ${sql.table(table)}
      order by "createdAt", ${sql.ref(column)}`.execute(db);
    return rows.map(({ id }) => id);
  };
  const offers = await sql`select o.id, coalesce(jsonb_array_length(o."editHistory"->'entries'), 0) + 1 as revision,
      (select count(*)::int from "storageOfferClaims" c where c."offerId" = o.id) as claims, o."freeGigabytes" as size,
      o."requiresSubscription", o."keepMinimum", o."isCredit", o.name, (select count(*)::int from "storageOfferClaims" c
        join "billingEntitlements" g on g.id = c."entitlementId" where c."offerId" = o.id and g."revokedAt" is null)
        as grants from "storageOffers" o order by o."createdAt", o.id`.execute(db);
  const repositories = await sql`select id from repositories order by id`.execute(db);
  const deletedUsers = await sql`select id from users where "deletionRequestedAt" is not null order by id`.execute(db);
  const members = await sql`select "testingGroupId" as "groupId", "userId" from "testingGroupMembers"
    order by 1, 2`.execute(db);
  const statements = await sql`select s."providerInvoiceId" as "invoiceId", c."userId" from "billingStatements" s
    join "billingSubscriptions" b on b.id = s."billingSubscriptionId"
    join "billingCustomers" c on c.id = b."billingCustomerId" where c."userId" is not null order by 1`.execute(db);
  const credits = await sql`select id, "userId" from "storageCredits" order by "createdAt", id`.execute(db);
  const drafts = await sql`select id from "emailCampaigns" where stage = 'draft' order by id`.execute(db);
  return {
    announcements: await ids('announcements'),
    credits: credits.rows,
    entitlements: await ids('billingEntitlements'),
    groups: await ids('testingGroups'),
    members: members.rows,
    deletedUsers: deletedUsers.rows.map(({ id }) => id),
    statements: statements.rows,
    links: await ids('testingGroupInviteLinks'),
    repositories: repositories.rows.map(({ id }) => id),
    campaigns: await ids('emailCampaigns'),
    drafts: drafts.rows.map(({ id }) => id),
    inviteCodes: await ids('inviteCodes'),
    offers: offers.rows,
    sessions: await ids('sessions'),
    subscriptions: await ids('billingSubscriptions'),
    suppressions: await ids('emailSuppressions'),
  };
};

const chooser = (random) => {
  const { next, pick, list } = random;
  const chance = (probability) => next() < probability;
  const maybe = (value, probability = 0.5) => (chance(probability) ? value() : undefined);
  const present = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
  const known = (ids) => (ids.length === 0 || chance(0.06) ? pick([NOBODY, 'nope']) : pick(ids.slice(-6)));
  const user = () => (chance(0.05) ? NOBODY : pick(USERS));
  return { chance, known, list, maybe, next, pick, present, user };
};

const stateSteps = (random) => {
  const { chance, pick } = random;
  const at = (days) => new Date(Date.now() + days * DAY + pick([0, 1, HOUR]));
  return {
    'state.subscription': () => {
      const id = pick(SUBSCRIPTIONS);
      const index = SUBSCRIPTIONS.indexOf(id);
      const start = at(-pick([1, 3, 20]));
      const status = pick(['new', 'active', 'active', 'inactive']);
      const subscription = {
        ...{ providerSubscriptionId: id, providerPriceId: pick(['price_1', 'price_2']) },
        ...{ providerCustomerId: `cus_${index}`, sub: pick([null, `sub-${index + 3}`]) },
        ...{ route: pick(['provider_merchant', 'self_managed']), status },
        inactiveReason: status === 'inactive' ? pick(['payment_failed', 'cancelled']) : null,
        ...{ paymentFailing: chance(0.2), currency: 'usd', startedAt: at(-30), currentPeriodStart: start },
        ...{ currentPeriodEnd: new Date(start.getTime() + 30 * DAY), cancelAt: pick([null, null, at(5)]) },
        ...{ endedAt: pick([null, null, null, null, at(-1)]), billingCountry: pick(['US', 'FR', null]) },
      };
      return async (lane) => void lane.state.subscriptions.set(id, subscription);
    },
    'state.invoice': () => {
      const id = pick(INVOICES);
      const index = INVOICES.indexOf(id);
      const start = new Date(START - (index % 4) * 30 * DAY - 5 * DAY);
      const status = pick(['draft', 'open', 'paid', 'paid']);
      const invoice = {
        ...{ providerInvoiceId: id, providerSubscriptionId: pick([SUBSCRIPTIONS[index % 5], null]), status },
        ...{ periodStart: start, periodEnd: new Date(start.getTime() + 30 * DAY), megabyteMonths: index * 100_000 },
        ...{ subtotal: index * 100, tax: 7, total: pick([0, index * 100 + 7]), currency: 'usd' },
        documentUrl: pick([null, 'https://invoice.example']),
        paidAt: status === 'paid' ? pick([null, at(-2)]) : null,
      };
      return async (lane) => void lane.state.invoices.set(id, invoice);
    },
    'state.provider': () => {
      const change = { fails: chance(0.15), enabled: chance(0.7) };
      return async (lane) => void Object.assign(lane.state, change);
    },
    'state.dueCampaigns': () => (lane) =>
      sql`update "emailCampaigns" set "scheduledAt" = '2026-01-01' where stage = 'scheduled'`.execute(lane.db),
    'state.claimInvite': () => {
      const discordUserId = pick([...DISCORD_USERS, '99999999999999999']);
      const row = {
        ...{ discordUserId, inviteCode: `DISCORD${discordUserId}`, discordUsername: 'd', invited: true },
        ...{ batchId: pick([null, ...BATCHES]), inviteUsed: chance(0.4), inviteUsedAt: pick([null, at(-1)]) },
      };
      return (lane) =>
        lane.db
          .insertInto('userAllowlist')
          .values(row)
          .onConflict((conflict) => conflict.doNothing())
          .execute();
    },
    'state.redeem': (known) => {
      const inviteCodeId = pick(known.inviteCodes);
      const userId = pick(USERS);
      return async (lane) => {
        if (inviteCodeId) {
          await lane.db
            .insertInto('inviteCodeRedemptions')
            .values({ inviteCodeId, userId })
            .onConflict((conflict) => conflict.doNothing())
            .execute();
        }
      };
    },
    'state.session': () => {
      const row = { userId: pick(USERS), accessToken: `token ${random.next()}`, kind: pick([null, 'cli', 'web']) };
      return (lane) => lane.db.insertInto('sessions').values(row).execute();
    },
    'state.group': () => {
      const row = { testingGroupId: pick(GROUPS), userId: pick(USERS), addedBy: 'staff' };
      return (lane) =>
        lane.db
          .insertInto('testingGroupMembers')
          .values(row)
          .onConflict((conflict) => conflict.doNothing())
          .execute();
    },
    'state.users': () => (lane) => seedUsers(lane.db),
    'state.schedule': (known) => {
      const repositoryId = pick(known.repositories);
      const cron = pick(['0 2 * * *', '*/15 * * * *', '30 9 * * 2']);
      const schedule = {
        ...{ schedules: jsonb([{ cron, timezone: pick(['UTC', 'Europe/Paris']) }]), paused: chance(0.1) },
        ...{ graceSeconds: pick([0, 600]), updatedAt: at(-pick([1, 3, 9])) },
      };
      const metrics = {
        ...{ sizeBytes: 5, lastStarted: pick([null, at(-1), at(-5)]), lastBackup: pick([null, at(-1), at(-2)]) },
        ...{ lastBackupStatus: pick([null, 'complete', 'failed', 'incomplete', 'cancelled']), lastBackupDuration: 3 },
        lastSuccessfulBackup: pick([null, at(-2), at(-4)]),
      };
      return async ({ db }) => {
        if (repositoryId) {
          await db
            .insertInto('repositorySchedules')
            .values({ repositoryId, ...schedule })
            .onConflict((conflict) => conflict.column('repositoryId').doUpdateSet(schedule))
            .execute();
          await db
            .insertInto('repositoryMetrics')
            .values({ id: repositoryId, ...metrics })
            .onConflict((conflict) => conflict.column('id').doUpdateSet(metrics))
            .execute();
        }
      };
    },
    'state.ticket': (known) => {
      const row = {
        ...{ token: `t${random.next()}`, oidcState: `s${random.next()}`, oidcCodeVerifier: 'v', userId: pick(USERS) },
        ...{ repositoryId: pick(known.repositories), action: 'repository.delete', expiresAt: at(pick([-9, -1, 1])) },
      };
      return (lane) => lane.db.insertInto('tickets').values(row).execute();
    },
    'state.checkout': () => {
      const index = pick([0, 1, 2]);
      const checkout = {
        ...{ provider: 'stripe', providerCheckoutId: `cs_${random.next()}`, route: 'self_managed', expiresAt: at(1) },
      };
      return async ({ db }) => {
        const customer = await db
          .selectFrom('billingCustomers')
          .select('id')
          .where('providerCustomerId', '=', `cus_${index}`)
          .executeTakeFirst();
        if (customer) {
          await db
            .insertInto('billingCheckouts')
            .values({ billingCustomerId: customer.id, ...checkout })
            .execute();
        }
      };
    },
    'state.grant': () => {
      const isForUser = chance(0.8);
      const freeGigabytes = pick([null, 1, 500, 5000]);
      const requiresSubscription = chance(0.4);
      const row = {
        ...{ userId: isForUser ? pick(USERS) : null, domain: isForUser ? null : 'futo.org', freeGigabytes },
        ...{ requiresSubscription, keepMinimum: requiresSubscription && freeGigabytes !== null && chance(0.5) },
        ...{ endsAt: pick([null, at(4), at(-1)]), reason: 'r', createdBy: 'staff', createdAt: at(-2) },
      };
      return async (lane) => {
        await lane.db
          .insertInto('billingEntitlements')
          .values(row)
          .execute()
          .catch(() => {});
      };
    },
    'state.credit': () => {
      const row = {
        ...{ userId: pick(USERS), source: pick(['staff', 'purchase']), reference: `credit ${random.next()}` },
        ...{ megabyteMonths: pick([1000, 400_000, 500_000, 3_000_000]), reason: 'r', createdBy: 'staff' },
        ...{ createdAt: at(-pick([0, 2, 4])), endsAt: pick([null, null, at(1), at(6), at(40)]) },
      };
      return (lane) => lane.db.insertInto('storageCredits').values(row).execute();
    },
    'state.creditClaim': () => {
      const change = { emailDueAt: at(-1), emailAttempts: 0 };
      return (lane) =>
        lane.db.updateTable('storageOfferClaims').set(change).where('creditId', 'is not', null).execute();
    },
  };
};

const serviceSteps = (random) => {
  const { chance, known: orUnknown, list, maybe, pick, present, user } = random;
  const at = (days) => new Date(Date.now() + days * DAY);
  const page = () => present({ cursor: maybe(() => 'nope', 0.03), limit: maybe(() => pick(['1', '2', '500'])) });
  const address = () => pick([...EMAILS, ...STRANGERS]);
  const audience = () => ({
    ...{ allUsers: chance(0.3), includeDisabled: chance(0.3), userIds: list(2, user), emails: list(2, address) },
    ...{ featureFlags: list(1, () => pick(FLAGS)), connectionTypes: list(1, () => pick(['immich', 'restic'])) },
    allowlistPending: chance(0.3),
  });
  const content = () => {
    const markdown = pick(['Hello {{name}}', '# Hi\n\n<b>&</b> {{email}}', 'Join: {{inviteUrl}}', 'Plain']);
    return present({ subject: pick(['News', 'Hi {{name}}']), markdown, preview: maybe(() => 'A preview', 0.3) });
  };
  const announcement = () => ({
    ...{ title: pick(['Hello', 'Другой']), body: 'Body', severity: pick(['info', 'warning', 'success']) },
    ...{ dismissable: chance(0.7), showSignedOut: chance(0.2), linkLabel: null, linkUrl: null },
    ...{ expiresAt: at(pick([1, 5, -1])), apps: [], connectionTypes: list(1, () => 'restic') },
    ...{ featureFlags: list(1, () => pick(FLAGS)), testingGroupIds: list(1, () => pick([...GROUPS, NOBODY])) },
  });
  const terms = () => {
    const isCredit = chance(0.4);
    const requiresSubscription = !isCredit && chance(0.4);
    return {
      ...(isCredit ? { isCredit, creditExpiresAt: pick([null, at(40), at(30), at(-1)]) } : {}),
      ...{ name: pick(['Testers', 'Friends']), freeGigabytes: pick([5, 500, 1500]), requiresSubscription },
      ...{ keepMinimum: requiresSubscription && chance(0.5), endsAt: pick([null, null, at(30), at(-1)]) },
      ...{ roleIds: pick([[ROLES[0]], ROLES]), discordUserIds: list(2, () => pick(DISCORD_USERS)) },
      emailTemplate: pick([null, 'generic', 'thank_you']),
    };
  };
  const offerOf = (known) => pick(known.offers.slice(-3)) ?? { id: NOBODY, revision: 1, claims: 0, grants: 0 };
  const member = () => ({ discordUserId: pick(DISCORD_USERS), roleIds: list(1, () => pick(ROLES)) });
  const subscriptionId = () => pick([...SUBSCRIPTIONS, 'sub_x']);
  const invoiceId = () => pick([...INVOICES, 'in_x']);
  const today = () => new Date(Date.now());
  const staffRequest = () => ({
    userId: pick([USERS[0], USERS[3], USERS[4], user()]),
    staffSub: 'staff',
    reason: 'asked',
  });
  const groupName = () => `group ${Math.floor(random.next() * 20)}`;
  const groupChange = () =>
    present({
      ...{
        description: maybe(() => pick([null, ' text '])),
        flags: maybe(() => list(2, () => pick(FLAGS.slice(0, 3)))),
      },
      discordTesterRole: maybe(() => chance(0.5)),
    });
  const entitlementTerms = () => ({
    ...{ requiresSubscription: chance(0.4), keepMinimum: false, endsAt: pick([null, null, at(5), at(-1)]) },
  });

  return {
    'allowlist.list': () => [page()],
    'allowlist.add': () => [present({ email: address(), staged: maybe(() => chance(0.5)) })],
    'allowlist.remove': () => [address()],
    'allowlist.invite': () => [{ emails: [address(), ...list(3, address)] }],
    'allowlist.inviteBatch': () => [{ count: pick([1, 2, 5]) }],
    'announcements.list': () => [],
    'announcements.get': (known) => [orUnknown(known.announcements)],
    'announcements.create': () => [AUTH, announcement()],
    'announcements.update': (known) => [
      AUTH,
      orUnknown(known.announcements),
      Object.fromEntries(Object.entries(announcement()).filter(() => chance(0.5))),
    ],
    'announcements.delete': (known) => [AUTH, orUnknown(known.announcements)],
    'discordInvites.listClaims': () => [],
    'discordInvites.revokeClaim': () => [pick([...DISCORD_USERS, '99999999999999999'])],
    'discordInvites.listBatches': () => [],
    'discordInvites.cancelBatch': () => [orUnknown(BATCHES), chance(0.5)],
    'features.list': () => [],
    'features.getForUser': () => [user()],
    'features.set': () => [
      AUTH,
      user(),
      pick(FLAGS),
      present({ value: chance(0.6), reason: maybe(() => pick(['why', ''])) }),
    ],
    'features.clear': () => [AUTH, user(), pick(FLAGS)],
    'features.listUsers': () => [pick(FLAGS)],
    'features.enableBatch': () => [AUTH, pick(FLAGS), { count: pick([1, 2]) }],
    'inviteCodes.list': () => [],
    'inviteCodes.get': (known) => [orUnknown(known.inviteCodes)],
    'inviteCodes.create': () => [
      present({
        name: `code ${Math.floor(random.next() * 40)}`,
        code: maybe(() => pick(['CUSTOM-1', 'CUSTOM-2', 'CUSTOM-3']), 0.4),
        maxUses: maybe(() => pick([1, 2 ** 31 - 1])),
        expiresAt: maybe(() => at(pick([-1, 9]))),
      }),
    ],
    'inviteCodes.revoke': (known) => [orUnknown(known.inviteCodes)],
    'sessions.listForUser': () => [user()],
    'sessions.delete': (known) => [orUnknown(known.sessions)],
    'sessions.deleteForUser': () => [user()],
    'settings.list': () => [],
    'settings.set': () => [
      pick(['global', 'site:eu', 'cluster:eu-1', 'site:nowhere', 'cluster:x', 'x']),
      pick([{}, { restic_pack_size_mib: 64 }, { connections_math: 'min(cores, 8)' }, { restic_pack_size_mib: 0 }, []]),
    ],
    'settings.delete': () => [pick(['global', 'site:eu', 'cluster:eu-1', 'x'])],
    'stats.get': () => [],
    'email.preview': () => [
      present({
        ...content(),
        category: pick(['transactional', 'marketing']),
        recipient: maybe(() => ({ email: address(), name: 'N' })),
      }),
    ],
    'email.sendTest': () => [present({ ...content(), category: 'marketing', to: address(), name: maybe(() => 'N') })],
    'email.resolveAudience': () => [audience(), pick(['transactional', 'marketing'])],
    'email.createCampaign': (known, count) => {
      const chosen = audience();
      const category = pick(['transactional', 'marketing']);
      return [
        AUTH,
        async () =>
          present({
            ...{ ...content(), category, audience: chosen, expectedRecipientCount: await count(chosen, category) },
            scheduledAt: maybe(() => at(pick([1, 9, -1, 400])), 0.4),
          }),
      ];
    },
    'email.saveDraft': (known) => [
      AUTH,
      { ...content(), category: pick([null, 'transactional', 'marketing']), audience: audience() },
      ...(chance(0.5) ? [orUnknown(known.campaigns)] : []),
    ],
    'email.sendDraft': (known, count) => {
      const id = orUnknown(known.drafts);
      const scheduledAt = maybe(() => at(1), 0.3);
      return [id, async () => present({ expectedRecipientCount: await count(id), scheduledAt })];
    },
    'email.unscheduleCampaign': (known) => [orUnknown(known.campaigns)],
    'email.deleteCampaign': (known) => [orUnknown(known.campaigns)],
    'email.runDueCampaigns': () => [],
    'email.listCampaigns': () => [
      present({ ...page(), stage: maybe(() => pick(['draft', 'scheduled', 'dispatched']), 0.4) }),
    ],
    'email.getCampaign': (known) => [orUnknown(known.campaigns)],
    'email.listRecipients': (known) => [
      orUnknown(known.campaigns),
      present({ ...page(), status: maybe(() => pick(['pending', 'sent', 'failed', 'suppressed']), 0.3) }),
    ],
    'email.retryCampaign': (known) => [orUnknown(known.campaigns)],
    'email.dispatch': (known) => [orUnknown(known.campaigns)],
    'email.listSuppressions': () => [present({ ...page(), q: maybe(() => pick(['user', '%', '']), 0.4) })],
    'email.addSuppression': () => [
      AUTH,
      present({
        email: address(),
        reason: pick(['unsubscribed', 'complained', 'bounced']),
        detail: maybe(() => 'asked', 0.4),
      }),
    ],
    'email.removeSuppression': (known) => [orUnknown(known.suppressions)],
    'offers.create': () => [AUTH.email, terms()],
    'offers.update': (known) => {
      const offer = offerOf(known);
      const isUpgrade = chance(0.6);
      const upgraded = isUpgrade ? { freeGigabytes: offer.size + 100, endsAt: null, name: offer.name } : {};
      const { requiresSubscription, keepMinimum, isCredit } = offer;
      const kept = { requiresSubscription, keepMinimum, ...(isCredit ? { isCredit } : { creditExpiresAt: null }) };
      return [
        AUTH.email,
        offer.id,
        {
          ...{ ...terms(), ...(offer.size && chance(0.8) ? kept : {}), ...(offer.size && isUpgrade ? upgraded : {}) },
          ...{ expectedRevision: chance(0.9) ? offer.revision : 7, expectedClaimCount: offer.claims },
          upgradeCount: isUpgrade && !isCredit ? offer.grants : 0,
        },
      ];
    },
    'offers.list': () => [],
    'offers.claims': (known) => [offerOf(known).id],
    'offers.close': (known) => [AUTH.email, offerOf(known).id],
    'offers.announcement': (known) => [offerOf(known).id],
    'offers.preview': (known) => [offerOf(known).id, member()],
    'offers.claim': (known) => {
      const offer = offerOf(known);
      const claimant = member();
      const linked = USERS[DISCORD_USERS.indexOf(claimant.discordUserId) + 1];
      return [
        offer.id,
        present({
          ...{ ...claimant, expectedUserId: chance(0.9) ? linked : NOBODY },
          expectedRevision: maybe(() => offer.revision, 0.9),
        }),
      ];
    },
    'grantEmails.send': () => {
      const index = Math.floor(random.next() * USERS.length);
      return [
        { id: USERS[index], email: EMAILS[index], disabled: index === 5 },
        {
          ...{ id: NOBODY, freeGigabytes: pick([null, 5, 1500]), requiresSubscription: chance(0.5) },
          ...{ keepMinimum: chance(0.5), endsAt: pick([null, at(4)]) },
        },
        pick([null, 'generic', 'thank_you']),
      ];
    },
    'billing.getPricing': () => [],
    'billing.getStatus': () => [user()],
    'billing.getUsage': () => [user()],
    'billing.getEntitlement': () => [user()],
    'billing.getPayerId': () => [user()],
    'billing.getCreditBalance': () => [user(), today(), ...(chance(0.5) ? [] : [pick([0, 4e11, 5e12])])],
    'billing.hasCreditAccess': () => [user(), ...(chance(0.5) ? [] : [at(pick([0, -2, 3]))])],
    'billing.getCurrentEntitlements': () => [USERS.filter(() => chance(0.5)), today()],
    'billing.getCarriedOver': (known) => [orUnknown(known.subscriptions), at(pick([0, -40]))],
    'billing.estimate': (known) => [orUnknown(known.subscriptions), at(-20), at(5)],
    'billing.ensureBackupAllowed': () => [{ id: user(), features: { billing: chance(0.9) } }],
    'billingSubscriptions.handleProviderEvent': () => {
      const event = {
        ...{ id: `evt_${Math.floor(random.next() * 200)}`, type: 'customer.changed' },
        ...{ occurredAt: at(-1), subscriptionId: pick([null, subscriptionId()]), invoiceId: pick([null, invoiceId()]) },
        problem: pick([null, null, 'something is off']),
      };
      return [Buffer.from(JSON.stringify(event)), { signature: chance(0.9) ? 'valid' : 'forged' }];
    },
    'billingSubscriptions.syncSubscription': () => [subscriptionId(), 'by hand'],
    'billingSubscriptions.syncStatement': () => [invoiceId()],
    'billingSubscriptions.cancel': () => [user()],
    'billingSubscriptions.keep': () => [user()],
    'billingSubscriptions.backfillPaidAt': () => (chance(0.5) ? [] : [2]),
    'billingUsage.runJobs': () => [today()],
    'testingGroups.list': () => [],
    'testingGroups.get': (known) => [orUnknown(known.groups)],
    'testingGroups.create': () => [AUTH, { name: groupName(), stage: pick([null, 'beta']), ...groupChange() }],
    'testingGroups.update': (known) => [
      AUTH,
      orUnknown(known.groups),
      present({ ...groupChange(), name: maybe(groupName), stage: maybe(() => pick([null, 'alpha', 'beta'])) }),
    ],
    'testingGroups.delete': (known) => [AUTH, orUnknown(known.groups)],
    'testingGroups.addMembers': (known) => [
      AUTH,
      orUnknown(known.groups),
      { userIds: list(4, user), notify: chance(0.7) },
    ],
    'testingGroups.removeMember': (known) => {
      const member = chance(0.8) ? pick(known.members) : undefined;
      return [AUTH, member?.groupId ?? orUnknown(known.groups), member?.userId ?? user()];
    },
    'testingGroups.createInviteLink': (known) => [
      AUTH,
      orUnknown(known.groups),
      present({ label: maybe(() => ' link '), maxUses: pick([null, 3]), expiresAt: pick([null, at(3)]) }),
    ],
    'testingGroups.revokeInviteLink': (known) => [pick(known.groups) ?? NOBODY, orUnknown(known.links)],
    'billingAdmin.getProviderUrl': () => [staffRequest()],
    'billingAdmin.resync': () => [staffRequest()],
    'billingAdmin.cancel': () => [{ ...staffRequest(), immediately: chance(0.3) }],
    'billingAdmin.closeForAccountDeletion': () => [staffRequest()],
    'billingAdmin.reactivate': () => [staffRequest()],
    'billingAdmin.resendStatement': (known) => {
      const statement = chance(0.8) ? pick(known.statements) : undefined;
      return [{ ...staffRequest(), invoiceId: invoiceId(), ...statement }];
    },
    'billingEntitlements.getUserEntitlements': () => [user()],
    'billingEntitlements.listEntitlements': () => [],
    'billingEntitlements.addUserEntitlement': () => [
      AUTH,
      user(),
      {
        ...{ ...entitlementTerms(), reason: 'because' },
        ...present({
          freeGigabytes: maybe(() => pick([5, 500])),
          emailTemplate: maybe(() => pick(['generic', 'thank_you'])),
        }),
      },
    ],
    'billingEntitlements.addDomainEntitlement': () => [
      AUTH,
      { domain: pick(['futo.org', 'example.com', 'c.io']), ...entitlementTerms(), reason: 'because' },
    ],
    'billingEntitlements.revokeEntitlement': (known) => [AUTH, orUnknown(known.entitlements)],
    'billingEntitlements.issueStorageCredits': () => {
      const request = Math.floor(random.next() * 60);
      const terms = {
        ...{ requestId: fixedId('7', request), gigabyteMonths: [500, 1, 2000][request % 3], reason: 'because' },
        endsAt: request % 4 ? null : new Date(START + 9 * DAY),
        ...(request % 2 ? { emailTemplate: 'generic' } : {}),
      };
      return [AUTH, chance(0.9) ? USERS[request % USERS.length] : user(), terms];
    },
    'billingEntitlements.revokeStorageCredits': (known) => {
      const credit = pick(known.credits.length > 0 ? known.credits : [{ id: NOBODY, userId: USERS[0] }]);
      return [AUTH, chance(0.8) ? credit.userId : user(), credit.id];
    },
    'billingDashboard.getOverview': () => (chance(0.7) ? [] : [at(-pick([1, 5]))]),
    'billingDashboard.getPaymentFailureDetails': () => [],
    'staffUsers.list': () => [
      present({
        ...{ ...page(), q: maybe(() => pick(['user', 'ADA', '%', '']), 0.4) },
        ...{ sort: maybe(() => pick(['createdAt', 'email'])), order: maybe(() => pick(['asc', 'desc'])) },
      }),
    ],
    'staffUsers.get': () => [user()],
    'staffUsers.getFamily': () => [user()],
    'staffUsers.liftFamilyWait': () => [AUTH, user(), { reason: 'asked' }],
    'staffUsers.linkDiscord': () => [
      user(),
      present({ discordUserId: pick([...DISCORD_USERS, '7']), discordUsername: maybe(() => 'someone') }),
    ],
    'staffUsers.unlinkDiscord': () => [user()],
    'staffUsers.update': (known) => [
      pick([...known.deletedUsers, user()]),
      present({ disabled: maybe(() => chance(0.3), 0.9) }),
    ],
    'staffUsers.delete': () => [pick([USERS[6], USERS[7], user()])],
    'staffUsers.deleteAccount': () => [AUTH, user(), { reason: 'asked', deleteFromAuthProvider: chance(0.5) }],
    'staffRepositories.list': () => [
      present({
        ...{ ...page(), sort: maybe(() => pick(['name', 'size', 'lastBackup'])) },
        ...{
          order: maybe(() => pick(['asc', 'desc'])),
          userId: maybe(user, 0.2),
          q: maybe(() => pick(['r', '']), 0.3),
        },
        ...{ connectionType: maybe(() => 'restic', 0.2), siteCode: maybe(() => pick(['eu', '']), 0.2) },
        ...{ worm: maybe(() => pick(['true', 'false']), 0.2) },
      }),
    ],
    'staffRepositories.get': (known) => [orUnknown(known.repositories)],
    'staffRepositories.create': () => [
      present({
        ...{ name: 'made by staff', userId: maybe(user), connectionType: maybe(() => pick(['restic', 'immich'])) },
        worm: maybe(() => chance(0.5)),
      }),
    ],
    'staffRepositories.url': (known) => [orUnknown(known.repositories)],
    'staffRepositories.update': (known) => [
      orUnknown(known.repositories),
      present({ name: maybe(() => 'renamed', 0.8), worm: maybe(() => chance(0.5)) }),
    ],
    'accountDeletion.run': () => [],
    'accountDeletion.deleteDue': () => [at(pick([0, 2]))],
    'backupOverdue.checkSchedules': () => [],
    'backupOverdue.markOverdue': () => [at(pick([0, 1, 3]))],
    'betaInvites.sync': () => [],
    'billingGauges.sync': () => [],
    'billingGauges.syncOpenPeriods': () => [],
    'billingNotices.sendNotices': () => [],
    'billingNotices.notify': () => [today()],
    'usageJob.runDailyJobs': () => [],
    'usageJob.clearStaleConfirmedIps': () => [],
    'emailScheduler.sendDueCampaigns': () => [],
    'inviteGauges.sync': () => [],
    'storageGauges.sync': () => [],
    'offerEmails.sendDue': () => [],
    'ticketCleanup.deleteExpired': () => [],
  };
};

const SELDOM = new Set([
  ...['sessions.deleteForUser', 'offers.close', 'settings.delete', 'staffUsers.deleteAccount'],
  ...['accountDeletion.deleteDue', 'testingGroups.delete', 'staffUsers.delete'],
]);
const OFTEN = [
  ...['email.createCampaign', 'email.createCampaign', 'email.saveDraft', 'offers.create', 'offers.claim'],
  ...['offers.claim', 'offers.claim', 'offers.update', 'offers.update', 'billingUsage.runJobs', 'billing.getStatus'],
  ...['billingSubscriptions.syncSubscription', 'billingSubscriptions.syncStatement', 'state.subscription'],
  ...['state.subscription', 'state.invoice', 'state.invoice', 'state.grant', 'state.claimInvite'],
  ...['state.credit', 'billingNotices.sendNotices', 'billingEntitlements.issueStorageCredits'],
  ...['billingSubscriptions.cancel', 'billingSubscriptions.keep', 'billingAdmin.resendStatement'],
  ...['testingGroups.addMembers', 'testingGroups.removeMember', 'state.checkout'],
  ...['billingAdmin.closeForAccountDeletion', 'billingAdmin.reactivate'],
];

// The answer shows how far the sending in the background has come, which the next steps and the tables show too.
const RACING = new Set(['email.createCampaign', 'email.sendDraft', 'email.retryCampaign']);
// A DTO gives the keys of this answer their order.
const SERIALIZED = new Set(['billing.getStatus']);
const withoutProgress = ({ campaign }) => {
  const { id, subject, audience, recipientCount, createdBy, scheduledAt, category } = campaign;
  return { id, subject, audience, recipientCount, createdBy, scheduledAt, category };
};

const untilSent = async ({ db }) => {
  for (let attempt = 0; attempt < 2000; attempt++) {
    const { rows } = await sql`select 1 from "emailCampaigns" where "leaseOwner" is not null`.execute(db);
    if (rows.length === 0) {
      return;
    }
    await pause(2);
  }
  throw new Error('an email campaign is still sending');
};

const settle = async (work) => {
  try {
    return { returned: await work() };
  } catch (error) {
    const { class: thrown, name, message, own } = portrait(error);
    const { node, line, file, routine, ...visible } = own;
    return { thrown: { class: name === 'PostgresError' ? name : thrown, name, message, own: visible } };
  }
};

// Several due campaigns are sent at the same time, and the usage of one day is read without an order.
// The parts of a sync run in parallel, and so do the reads of an overview.
const UNORDERED = new Set([
  ...['email.runDueCampaigns', 'emailScheduler.sendDueCampaigns', 'billingUsage.runJobs', 'usageJob.runDailyJobs'],
  ...['billingGauges.sync', 'inviteGauges.sync', 'billingDashboard.getPaymentFailureDetails'],
]);

const runStep = async (lane, call, parameters) => {
  const [service, method] = call.split('.');
  lane.log.length = 0;
  const outcome = await settle(async () => {
    const value = await lane.services[service][method](...parameters);
    return RACING.has(call) ? withoutProgress(value) : portrait(value);
  });
  if (service === 'email' || service === 'emailScheduler') {
    await untilSent(lane);
  }
  const { log, ...shown } = repeatable({ outcome, log: lane.log }, await readSecrets(lane));
  if (UNORDERED.has(call)) {
    const keyOf = ([name, parameters]) => JSON.stringify([parameters.at(-1) ?? null, name, parameters]);
    log.sort((left, right) => (keyOf(left) < keyOf(right) ? -1 : 1));
  }
  return { ...shown, log, order: SERIALIZED.has(call) ? undefined : JSON.stringify(shown.outcome) };
};

const FOREIGN_KEY_VIOLATION = '23503';

const ignoreDeletedUser = (error) => {
  if (error.code !== FOREIGN_KEY_VIOLATION) {
    throw error;
  }
};

const tablesOf = async (db) => {
  const { rows } = await sql`select tablename as name from pg_tables where schemaname = 'public'
    and tablename not like 'kysely%' order by 1`.execute(db);
  return rows.map(({ name }) => name);
};

const dump = async (lane) => repeatable(await dumpTables(lane.db, await tablesOf(lane.db)), await readSecrets(lane));

describe('services on their repositories and PostgreSQL', () => {
  const lanes = [];
  const succeeded = new Map();
  const failed = new Set();
  const initial = { ...env };

  beforeAll(async () => {
    Object.assign(env, {
      ...{ EMAIL_UNSUBSCRIBE_SECRET: 'secret', BILLING_STARTS_AT: new Date(START - 5 * DAY) },
      ...{ BILLING_RETURN_URL: 'https://futo.example/billing', BILLING_SELF_MANAGED_COUNTRIES: ['US'] },
    });
    for (const [isOriginal, isNative] of [
      [true, false],
      [false, false],
      [false, true],
    ]) {
      lanes.push(await buildLane(isOriginal, isNative));
    }
  }, 120_000);

  afterAll(async () => {
    jest.useRealTimers();
    Object.assign(env, initial);
    await Promise.all(lanes.map(({ drop }) => drop()));
  });

  it.each(PROGRAMS)(
    'answers, calls, logs and writes like the original for the random program %i',
    async (seed) => {
      stopDate(START);
      for (const { db, batchKeys, secrets, state } of lanes) {
        batchKeys.clear();
        secrets.clear();
        const tables = await tablesOf(db);
        await sql`truncate ${sql.join(tables.map((name) => sql.table(name)))} cascade`.execute(db);
        await sql`alter sequence parity restart`.execute(db);
        await seedRows(db);
        Object.assign(state, providerState());
      }
      const random = { ...randomSource(seed) };
      const choices = { ...random, ...chooser(random) };
      const changes = stateSteps(choices);
      const calls = serviceSteps(choices);
      const names = [...Object.keys(changes), ...Object.keys(calls), ...OFTEN, ...OFTEN, ...OFTEN];
      const count = async (audience, category) => {
        const { email } = lanes[0].services;
        if (typeof audience === 'string') {
          const { campaign } = await email.getCampaign(audience).catch(() => ({}));
          return campaign ? await count(campaign.audience, campaign.category) : 1;
        }
        const { count: recipients } = await email.resolveAudience(audience, category).catch(() => ({}));
        return choices.chance(0.9) && recipients ? recipients : 1;
      };

      for (let index = 0; index < STEPS; index++) {
        let call = choices.pick(names);
        if (SELDOM.has(call) && choices.chance(0.7)) {
          call = 'state.provider';
          await Promise.all(lanes.map(async ({ state }) => Object.assign(state, { fails: false, enabled: true })));
          continue;
        }
        const known = await readKnown(lanes[0].db);
        if (call in changes) {
          const change = changes[call](known);
          await Promise.all(lanes.map((lane) => change(lane).catch(ignoreDeletedUser)));
        } else {
          const parameters = [];
          for (const parameter of calls[call](known, count)) {
            parameters.push(typeof parameter === 'function' ? await parameter() : parameter);
          }
          const [expected, ...actual] = await Promise.all(lanes.map((lane) => runStep(lane, call, parameters)));
          for (const seen of actual) {
            expect([index, call, parameters, seen]).toStrictEqual([index, call, parameters, expected]);
          }
          if (expected.outcome.thrown) {
            failed.add(expected.outcome.thrown.message);
          } else {
            succeeded.set(call, (succeeded.get(call) ?? 0) + 1);
          }
        }
        if (index % 50 === 0) {
          const [expected, ...actual] = await Promise.all(lanes.map((lane) => dump(lane)));
          for (const seen of actual) {
            expect([index, call, seen]).toStrictEqual([index, call, expected]);
          }
        }
        jest.setSystemTime(Date.now() + choices.pick([0, 1000, HOUR / 4]));
      }
      const [expected, ...actual] = await Promise.all(lanes.map((lane) => dump(lane)));
      for (const seen of actual) {
        expect(seen).toStrictEqual(expected);
      }
    },
    300_000,
  );

  it('gave every method work that succeeds', () => {
    const missing = Object.keys(serviceSteps(chooser(randomSource(1)))).filter((call) => !succeeded.has(call));
    expect(missing).toEqual([]);
    const expected = [
      'Cannot delete a user that still owns repositories',
      'Credit offers can only change the terms of future credits',
      'Choose a future credit expiry',
      'Eligible grants changed. Review the offer again.',
      'Offer changed. Reload and review the latest terms.',
      'Only drafts can be edited',
      'Subscribe on the billing page to start backing up.',
      'There is no scheduled cancellation to undo',
      'These credits cannot be withdrawn. Refresh the balance.',
      'This account is being deleted',
      'This request already issued different credits. Reload the balance.',
      'This user has no eligible subscription',
      'This user has open billing that cannot be closed from here',
      'This user is not waiting to join a family',
      'Your storage credits cannot cover this period. Add credits or subscribe to resume backups and restores.',
    ];
    expect(expected.filter((message) => !failed.has(message))).toEqual([]);
  });
});
