import { signUnsubscribeToken } from '@common/server/email';
import { jest } from '@jest/globals';
import { apiEnv } from '@oracle/env.api.ts';
import { env } from '@oracle/env.ts';
import { sql } from 'kysely';
import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { stopDate } from '../../js/clock.mjs';
import { portrait } from '../../js/outcome.mjs';
import { dumpTables, makeRepeatable, openDatabase } from '../../js/postgres.mjs';
import { randomSource } from '../../js/random.mjs';

const STEPS = 700;
const PROGRAMS = Array.from({ length: Number(process.env.SERVICE_PROGRAMS ?? 12) }, (_, index) => index + 1);
const RACE_ROUNDS = Number(process.env.RACE_ROUNDS ?? 3);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const REAL_NOW = Date.now();
const START = Date.UTC(2026, 2, 10, 9, 30);

const REPOSITORIES = {
  accounts: ['billingAccount', 'BillingAccountRepository'],
  announcements: ['announcement', 'AnnouncementRepository'],
  apiTokens: ['apiToken', 'ApiTokenRepository'],
  connections: ['connection', 'ConnectionRepository'],
  credits: ['storageCredit', 'StorageCreditRepository'],
  customers: ['billingCustomer', 'BillingCustomerRepository'],
  database: ['database', 'DatabaseRepository'],
  discord: ['discord', 'DiscordRepository'],
  entitlements: ['billingEntitlement', 'BillingEntitlementRepository'],
  groups: ['testingGroup', 'TestingGroupRepository'],
  history: ['repositoryMetricsHistory', 'RepositoryMetricsHistoryRepository'],
  metrics: ['repositoryMetrics', 'RepositoryMetricsRepository'],
  notifications: ['backupNotification', 'BackupNotificationRepository'],
  repositories: ['repository', 'RepositoryRepository'],
  schedules: ['repositorySchedule', 'RepositoryScheduleRepository'],
  sessions: ['session', 'SessionRepository'],
  settings: ['settings', 'SettingsRepository'],
  subscriptions: ['billingSubscription', 'BillingSubscriptionRepository'],
  supportSessions: ['supportLogSession', 'SupportLogSessionRepository'],
  suppressions: ['emailSuppression', 'EmailSuppressionRepository'],
  tickets: ['ticket', 'TicketRepository'],
  usage: ['billingUsage', 'BillingUsageRepository'],
  users: ['user', 'UserRepository'],
};

const SERVICES = {
  announcements: ['api/announcement', 'AnnouncementService', ['announcements']],
  apiTokens: ['api/apiToken', 'ApiTokenService', ['apiTokens', 'tokenCache', 'crypto', 'wideContext']],
  auth: [
    'api/auth',
    'AuthService',
    [
      ...['logger', 'oidc', 'users', 'crypto', 'sessions', 'wideContext', 'connections', 'tickets', 'repositories'],
      '$apiTokens',
    ],
  ],
  billing: [
    'billing',
    'BillingService',
    ['accounts', 'customers', 'subscriptions', 'usage', 'provider', 'users', 'entitlements', 'credits', 'logger'],
  ],
  billingSubscriptions: [
    'billingSubscription',
    'BillingSubscriptionService',
    ['$billing', 'customers', 'subscriptions', 'provider', 'database', 'users', 'logger'],
  ],
  checkouts: [
    'api/billingCheckout',
    'BillingCheckoutService',
    ['$billing', '$billingSubscriptions', 'customers', 'subscriptions', 'provider', 'users', 'database', 'jwt'],
  ],
  connections: ['api/connection', 'ConnectionService', ['connections', 'repositories']],
  discord: ['api/discord', 'DiscordService', ['discord', 'crypto']],
  emailPreferences: ['api/emailPreferences', 'EmailPreferencesService', ['suppressions', 'logger']],
  families: ['api/family', 'FamilyService', ['accounts', '$checkouts', 'database', 'crypto', 'email', 'logger']],
  groups: ['api/testingGroup', 'TestingGroupService', ['groups', 'logger']],
  meta: ['api/meta', 'MetaService', ['topology', 'settings']],
  notifications: [
    'api/backupNotification',
    'BackupNotificationService',
    ['notifications', 'connections', 'suppressions', 'email', 'logger'],
  ],
  metrics: [
    'api/metrics',
    'MetricsService',
    ['logger', 'repositories', 'metrics', 'history', 'schedules', 'backupEnds', 'metricService'],
  ],
  repositories: [
    'api/repository',
    'RepositoryService',
    ['jwt', 'repositories', 'wideContext', 'connections', 'topology', '$billing', 'schedules'],
  ],
  sessions: ['api/session', 'SessionService', ['sessions']],
  supportLogs: ['api/supportLog', 'SupportLogService', ['supportSessions', 'jwt', 'wideContext']],
};

const TOPOLOGY = {
  default_site: 'eu',
  sites: ['eu', 'us'].map((code) => ({
    ...{ code, display_name: code, description: '', rest_url: `https://${code}.example`, default_cluster: `${code}-1` },
    clusters: [{ code: `${code}-1`, display_name: 'One', active: true }],
  })),
};

const load = async (isOriginal) => {
  const importClass = async (kind, [file, name]) => {
    const module = isOriginal
      ? await import(`@oracle/${kind}/${file}.${kind === 'services' ? 'service' : 'repository'}.ts`)
      : await import(`src/${kind}/${file}.${kind === 'services' ? 'service' : 'repository'}.js`);
    return module[name];
  };
  const classes = { TokenCache: await importClass('repositories', ['apiTokenCache', 'ApiTokenCacheRepository']) };
  for (const [kind, sources] of Object.entries({ repositories: REPOSITORIES, services: SERVICES })) {
    classes[kind] = {};
    for (const [name, source] of Object.entries(sources)) {
      classes[kind][name] = await importClass(kind, source);
    }
  }
  return classes;
};

const fixedId = (kind, index) => `${kind}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const pool = (kind, size) => Array.from({ length: size }, (_, index) => fixedId(kind, index));
const USERS = pool('a', 6);
const GROUPS = pool('c', 3);
const NOBODY = fixedId('f', 99);
const EMAILS = USERS.map((_, index) => (index % 3 ? `user${index}@futo.org` : `User${index}@Example.com`));
const DISCORD_USERS = Array.from({ length: 6 }, (_, index) => `12345678901234567${index}`);
const THREADS = ['thread-0', 'thread-1', 'thread-2', 'thread-3'];
const LINKS = ['link-0', 'link-1', 'link-2', 'link-3'];
const CODES = ['ALLOW-0', 'ALLOW-1', 'REUSE-0', 'REUSE-1', 'reuse-0 ', 'UNKNOWN'];
const REPORTS = pool('d', 40);

const seedRows = async (db) => {
  const insert = (table, rows) => db.insertInto(table).values(rows).execute();
  await insert(
    'users',
    USERS.map((id, index) => ({
      ...{ id, sub: `sub-${index}`, name: ['Ada', '', "O'Brien"][index % 3], email: EMAILS[index] },
      ...{ disabled: index === 5, createdAt: new Date(START - index * DAY) },
    })),
  );
  await insert('testingGroups', [
    { id: GROUPS[0], name: 'Alpha', stage: 'alpha', flags: [], discordTesterRole: true },
    { id: GROUPS[1], name: 'Restic', description: 'Testers', stage: null, flags: ['connection-restic', 'gone'] },
    { id: GROUPS[2], name: 'Beta', stage: 'beta', flags: ['families'] },
  ]);
  await insert(
    'testingGroupInviteLinks',
    LINKS.map((token, index) => ({
      ...{ testingGroupId: GROUPS[index % 3], token, maxUses: index ? null : 2, createdBy: 'staff' },
      revokedAt: index === 3 ? new Date(START) : null,
    })),
  );
  await insert(
    'userAllowlist',
    [0, 1, 2].map((index) => ({ email: `new${index}@futo.org`, inviteCode: `ALLOW-${index}`, invited: index < 2 })),
  );
  await insert(
    'inviteCodes',
    [0, 1].map((index) => ({ code: `REUSE-${index}`, name: `code ${index}`, maxUses: index ? null : 2 })),
  );
  await insert(
    'announcements',
    ['info', 'danger', 'warning', 'success'].map((severity, index) => ({
      ...{ title: `t${index}`, body: 'b', severity, dismissable: true, showSignedOut: index % 2 === 0 },
      ...{ linkLabel: index ? 'More' : null, linkUrl: index > 1 ? 'https://futo.org' : null, createdBy: 'staff' },
      ...{ expiresAt: new Date(Date.UTC(2100, 0, 1)), apps: index === 3 ? ['web'] : [], connectionTypes: [] },
      ...{ featureFlags: index === 2 ? ['families'] : [], testingGroupIds: [] },
    })),
  );
  await insert('settings', [
    { scope: 'global', value: { restic_pack_size_mib: 64 } },
    { scope: 'site:us', value: { a: [1, null] } },
    { scope: 'cluster:eu-1', value: { b: 'x' } },
  ]);
  await insert(
    'storageCredits',
    [0, 2, 3].map((index) => ({
      ...{ userId: USERS[index], source: 'purchase', reference: `credit ${index}`, reason: 'r', createdBy: 'staff' },
      ...{ megabyteMonths: index === 2 ? 1000 : 600_000, createdAt: new Date(START - DAY) },
      endsAt: index === 3 ? new Date(START + DAY / 24) : null,
    })),
  );
};

const providerState = () => ({
  ...{ claims: { sub: 'sub-0', name: 'Ada', email: EMAILS[0] }, device: 'complete', isFailing: false },
  ...{ subscriptions: new Map(), issued: { apiTokens: [], families: [] }, counter: 0 },
  ...{ delay: 0, running: 0, busiest: 0 },
});

// The sequence keeps counting when a transaction rolls back, so a fault can end while a transaction is tried again.
const allowFaults = async (db) => {
  await sql`create sequence parity_faults`.execute(db);
  await sql`create function parity_fault() returns trigger language plpgsql as $$ begin
    if nextval('parity_faults') <= tg_argv[1]::int then
      raise exception 'injected fault' using errcode = tg_argv[0];
    end if;
    return case when tg_op = 'DELETE' then old else new end;
  end $$`.execute(db);
};

/** Makes the next writes of a table fail until the returned function is called. */
const injectFault = async (db, { table, code, times }) => {
  await sql`alter sequence parity_faults restart`.execute(db);
  await sql`create trigger parity_fault before insert or update or delete on ${sql.table(table)}
    for each row execute function parity_fault(${sql.lit(code)}, ${sql.lit(String(times))})`.execute(db);
  return () => sql`drop trigger parity_fault on ${sql.table(table)}`.execute(db);
};

const isDefined = (value) => value !== undefined;
const nothing = () => {};

const describeTime = (value) => {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Math.abs(time - REAL_NOW) < DAY ? 'server time' : value;
};

const ISO_TIME = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)/g;

/** Hides what the database clock and the random source of each side decide. */
const repeatable = (value, secrets) => {
  if (value instanceof Date) {
    return describeTime(value);
  }
  if (typeof value === 'string') {
    const text = value.replaceAll(ISO_TIME, (time) => describeTime(time));
    return secrets.get(text) ?? text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => repeatable(item, secrets));
  }
  if (value?.constructor === Object) {
    // A failed statement of the Rust client is an error of another class with the same name.
    const seen = value.name === 'PostgresError' && 'class' in value ? { ...value, class: value.name } : value;
    return Object.fromEntries(Object.entries(seen).map(([key, item]) => [key, repeatable(item, secrets)]));
  }
  return value;
};

const readVerifiers = async ({ db, secrets }) => {
  const { rows } = await sql`select id, "oidcCodeVerifier" as verifier from tickets`.execute(db);
  for (const { id, verifier } of rows) {
    secrets.set(verifier, `verifier of ${id}`);
  }
  return secrets;
};

const createProvider = (state, recorded) => {
  const reachable =
    (answer) =>
    async (...parameters) => {
      if (state.isFailing) {
        throw new Error('provider is unreachable');
      }
      return await answer(...parameters);
    };
  // These calls are only made while the billing lock of their account is held.
  const exclusive = (answer) =>
    reachable(async (...parameters) => {
      state.busiest = Math.max(state.busiest, ++state.running);
      if (state.delay > 0) {
        await setTimeout(state.delay);
      }
      state.running--;
      return answer(...parameters);
    });
  const activate = ({ providerCustomerId, sub, billingCountry }) => {
    const id = `sub_${state.subscriptions.size}`;
    const now = Date.now();
    state.subscriptions.set(id, {
      ...{ providerSubscriptionId: id, providerPriceId: 'price_1', providerCustomerId, sub, route: 'self_managed' },
      ...{ status: 'active', inactiveReason: null, paymentFailing: false, currency: 'usd', startedAt: new Date(now) },
      ...{
        currentPeriodStart: new Date(now),
        currentPeriodEnd: new Date(now + 30 * DAY),
        cancelAt: null,
        endedAt: null,
      },
      billingCountry,
    });
    return { status: 'active', providerSubscriptionId: id };
  };
  return {
    ...{ name: 'stripe', usageLimits: { maxEventAgeDays: 35 }, isEnabled: () => true },
    ...recorded('provider', {
      cancelNow: reachable(nothing),
      closeCheckout: reachable(nothing),
      createManagementUrl: reachable((id) => `https://portal.example/${id}`),
      findOrCreateCustomer: reachable(({ sub }) => `cus_${sub}`),
      getCurrentPrice: reachable(() => ({ perTerabyteMonth: '6', currency: 'usd' })),
      getPrice: reachable(() => ({ unitAmountDecimal: '0.0006', currency: 'usd' })),
      getSubscription: reachable((id) => state.subscriptions.get(id) ?? null),
      listSubscriptions: exclusive((customer) =>
        [...state.subscriptions.values()]
          .filter(({ providerCustomerId, endedAt }) => providerCustomerId === customer && !endedAt)
          .map(({ providerSubscriptionId, startedAt, billingCountry }) => ({
            ...{ providerSubscriptionId, state: 'entitling', createdAt: startedAt, confirmationToken: null },
            billingCountry,
          })),
      ),
      pay: exclusive(activate),
      payOpenInvoices: reachable(nothing),
      readCard: reachable(() => ({ billingCountry: 'US', billingPostcode: '12345', cardCountry: 'FR' })),
      startCheckout: exclusive(({ sub }) => ({
        ...{ id: `cs_${sub}_${Date.now()}`, url: 'https://pay.example' },
        expiresAt: new Date(Date.now() + DAY),
      })),
      startPayment: reachable(() => ({ publishableKey: 'pk_1', customerSessionClientSecret: 'secret' })),
    }),
  };
};

const createIdentityProvider = (state, recorded) => ({
  ...recorded('oidc', {
    authorize: async (challenge, given) => ({
      ...{ redirectTo: new URL('https://idp.example/authorize'), state: given ?? 'state' },
      codeVerifier: challenge ? undefined : 'verifier',
    }),
    authorizeTicket: async () => ({ redirectTo: new URL('https://idp.example/ticket') }),
    callback: async () => state.claims,
    callbackTicket: async () => ({ claims: state.claims, accessToken: 'idp token' }),
    initiateDeviceCode: async () => ({
      ...{ device_code: 'device', user_code: 'AB-CD', verification_uri: 'https://idp.example/device', expires_in: 600 },
    }),
    logout: () => new URL('https://idp.example/logout'),
    pollDeviceCode: async () => ({
      status: state.device,
      ...(state.device === 'complete' && { claims: state.claims }),
    }),
    revoke: async () => {
      if (state.isFailing) {
        throw new Error('revocation failed');
      }
    },
  }),
});

const buildLane = async (isOriginal, isNative) => {
  const { db, name, drop } = await openDatabase();
  const lane = { db, drop, log: [], pending: [], secrets: new Map(), services: {}, state: providerState() };
  const { log, services, state } = lane;
  const recorded = (label, methods) =>
    Object.fromEntries(
      Object.entries(methods).map(([method, answer]) => [
        method,
        (...parameters) => {
          log.push([`${label}.${method}`, portrait(parameters.slice(0, parameters.findLastIndex(isDefined) + 1))]);
          return answer(...parameters);
        },
      ]),
    );
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const dependencies = {
    backupEnds: {
      notifyBackupEnd: async (backup) => {
        const sent = services.notifications.notifyBackupEnd(backup);
        lane.pending.push(sent);
        await sent;
      },
    },
    crypto: {
      randomHex: (bytes) =>
        createHash('sha256')
          .update(`${bytes} ${state.counter++}`)
          .digest('hex')
          .slice(0, bytes * 2),
      sha256Hex: (value) => createHash('sha256').update(value).digest('hex'),
    },
    email: recorded('email', {
      isEnabled: () => true,
      send: async () => {
        if (state.isFailing) {
          throw new Error('email is unreachable');
        }
      },
    }),
    jwt: recorded('jwt', {
      sign: (payload, { subject, audience, expiresIn } = {}) => encode([payload, { subject, audience, expiresIn }]),
      verify: (token) => {
        const [payload, options] = JSON.parse(Buffer.from(token, 'base64url').toString());
        return { ...payload, sub: options.subject };
      },
    }),
    logger: recorded('logger', { debug: nothing, info: nothing, warn: nothing, error: nothing }),
    metricService: {
      getCounter: (metric) => recorded(metric, { add: nothing }),
      getGauge: (metric) => recorded(metric, { record: nothing }),
    },
    oidc: createIdentityProvider(state, recorded),
    provider: createProvider(state, recorded),
    wideContext: recorded('wideContext', { addContext: nothing, assignContext: nothing, setErrorCause: nothing }),
  };

  const Topology = (await import('@oracle/repositories/topology.repository.ts')).TopologyRepository;
  const topology = new Topology();
  topology.topology = TOPOLOGY;
  dependencies.topology = topology;

  const classes = await load(isOriginal);
  dependencies.tokenCache = new classes.TokenCache();
  for (const [key, Repository] of Object.entries(classes.repositories)) {
    const parameters = key === 'database' ? [dependencies.logger] : [];
    dependencies[key] = new Repository(isNative ? name : db, ...parameters);
  }
  for (const [key, [, , names]] of Object.entries(SERVICES)) {
    const parameters = names.map((item) => (item.startsWith('$') ? services[item.slice(1)] : dependencies[item]));
    services[key] = new classes.services[key](...parameters);
  }
  await makeRepeatable(db);
  await allowFaults(db);
  return Object.assign(lane, { locks: dependencies.database.locks });
};

const readKnown = async ({ db, state }) => {
  const rows = async (table, columns) => {
    const { rows: found } = await sql`select ${sql.join(columns.map((name) => sql.ref(name)))}
      from ${sql.table(table)} t order by to_jsonb(t) ->> 'createdAt', ${sql.ref(columns[0])}`.execute(db);
    return found;
  };
  return {
    batches: await rows('discordInviteBatches', ['id']),
    apiTokens: await rows('apiTokens', ['id', 'userId']),
    connections: await rows('connections', ['id', 'userId']),
    invites: await rows('billingAccountInvites', ['id', 'billingAccountId']),
    accounts: await rows('billingAccounts', ['id', 'ownerId']),
    requests: await rows('discordLinkRequests', ['code', 'allowlistId']),
    repositories: await rows('repositories', ['id', 'userId', 'connectionId', 'worm']),
    sessions: await rows('sessions', ['id', 'userId', 'accessToken', 'connectionId']),
    supportSessions: await rows('supportLogSessions', ['id', 'userId']),
    threads: await rows('discordTickets', ['id', 'threadId', 'freshdeskTicketId']),
    tickets: await rows('tickets', [
      ...['id', 'token', 'oidcState', 'userId', 'repositoryId', 'connectionId', 'action', 'validAt', 'consumedAt'],
    ]),
    members: await rows('billingAccountMembers', ['userId', 'billingAccountId']),
    users: await rows('users', ['id', 'sub', 'email', 'name']),
    issued: state.issued,
  };
};

const chooser = (random) => {
  const { next, pick } = random;
  const chance = (probability) => next() < probability;
  const maybe = (value, probability = 0.5) => (chance(probability) ? value() : undefined);
  const present = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
  const recent = (rows, other) => (rows.length === 0 || chance(0.05) ? other : pick(rows.slice(-8)));
  return { ...random, chance, maybe, present, recent };
};

const identity = ({ chance, pick }, known) => {
  if (chance(0.25)) {
    const index = Math.floor(pick([0, 1, 2, 3, 4, 5]));
    return { sub: `new-${index}`, given_name: 'New', family_name: `N${index}`, email: `new${index}@futo.org` };
  }
  const { sub, email, name } = pick(known.users);
  return { sub, name: name || undefined, email: chance(0.95) ? email : undefined };
};

const stateSteps = (random) => {
  const { chance, pick } = random;
  return {
    'state.identity': (known) => {
      const claims = {
        ...identity(random, known),
        auth_time: Math.floor(Date.now() / 1000) + pick([0, 5, -100 * DAY]),
      };
      const device = pick([
        'pending',
        'slow_down',
        'expired',
        'denied',
        ...Array.from({ length: 8 }, () => 'complete'),
      ]);
      return (lane) => void Object.assign(lane.state, { claims, device });
    },
    'state.ticketOwner': (known) => {
      const ticket = known.tickets.findLast(({ validAt }) => validAt === null);
      const { sub, email, name } = known.users.find(({ id }) => id === ticket?.userId) ?? known.users[0];
      const claims = { sub, email, name, auth_time: Math.floor(Date.now() / 1000) };
      return (lane) => void Object.assign(lane.state, { claims });
    },
    'state.failure': () => {
      const isFailing = chance(0.15);
      return (lane) => void Object.assign(lane.state, { isFailing });
    },
    'state.overdue': (known) => {
      const { id } = random.recent(known.repositories, { id: NOBODY });
      const overdueNotifiedAt = chance(0.7) ? new Date(START) : null;
      return ({ db }) =>
        db
          .updateTable('repositorySchedules')
          .set({ overdueSince: new Date(START), overdueNotifiedAt })
          .where('repositoryId', '=', id)
          .execute();
    },
    'state.group': () => {
      const row = { testingGroupId: pick(GROUPS), userId: pick(USERS), addedBy: 'staff' };
      return ({ db }) =>
        db
          .insertInto('testingGroupMembers')
          .values(row)
          .onConflict((conflict) => conflict.doNothing())
          .execute();
    },
    'state.expiry': () => {
      const [table, hours] = [pick(['billingAccountInvites', 'discordLinkRequests', 'tickets']), pick([1, 24])];
      return ({ db }) =>
        sql`update ${sql.table(table)} set "expiresAt" = "expiresAt" - ${hours} * interval '1 hour'`.execute(db);
    },
    'state.familyWait':
      () =>
      ({ db }) =>
        sql`update "billingAccountMemberHistory" set "leftAt" = "leftAt" - interval '20 days'`.execute(db),
    'state.subscriptionEnd': () => (lane) => {
      for (const [id, subscription] of lane.state.subscriptions) {
        const ended = { status: 'inactive', inactiveReason: 'cancelled', endedAt: new Date(Date.now()) };
        lane.state.subscriptions.set(id, { ...subscription, ...ended });
      }
      return sql`update "billingSubscriptions" set status = 'inactive', "inactiveReason" = 'cancelled',
        "endedAt" = ${new Date(Date.now())} where "endedAt" is null`.execute(lane.db);
    },
  };
};

const serviceSteps = (random) => {
  const { chance, list, maybe, next, pick, present, recent } = random;
  const someone = { id: NOBODY, userId: USERS[0], connectionId: NOBODY, worm: false };
  const actAs = (known, userId = pick(known.users).id) => {
    const user = known.users.find(({ id }) => id === userId) ?? known.users[0];
    const session = known.sessions.findLast((row) => row.userId === user.id);
    const isToken = !session || chance(0.05);
    return {
      ...{ id: user.id, sub: user.sub, name: user.name, email: user.email },
      ...{ sessionId: isToken ? null : session.id, connectionId: session?.connectionId ?? null },
      ...{ apiTokenId: isToken ? NOBODY : null, scopes: isToken ? ['account:read'] : null },
      features: { families: chance(0.8), 'connection-restic': chance(0.7), billing: chance(0.2) },
    };
  };
  const owned = (known, rows) => {
    const row = recent(rows, someone);
    return [actAs(known, chance(0.93) ? row.userId : undefined), row];
  };
  const onOwned =
    (kind, ...rest) =>
    (known) => {
      const [auth, { id }] = owned(known, known[kind]);
      return [auth, id, ...rest.map((make) => make(known))];
    };
  const onlyAuth = (known) => [actAs(known)];
  const cookies = (values) => ({
    'user-agent': pick(['Firefox', '', 'x'.repeat(600)]),
    cookie: Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `yucca-${name}=${encodeURIComponent(value)}`)
      .join('; '),
  });
  const ip = () => pick([null, '::1', '10.0.0.1']);
  const client = () => maybe(() => ({ ip: ip(), userAgent: pick([null, 'Firefox']) }), 0.8);
  const preferences = () => {
    const [onSuccess, onWarning, onFailure] = [chance(0.6), chance(0.7), chance(0.8)];
    return present({
      ...{ onSuccess, onWarning, onFailure, frequency: pick(['every', 'change']) },
      ...{ onOverdue: maybe(() => chance(0.7)), overdueGraceHours: maybe(() => pick([1, 24, 336])) },
    });
  };
  const expiresAt = () => pick([null, null, new Date(Date.now() + pick([DAY, 5 * MINUTE])), new Date(Date.now() - 1)]);
  const target = ({ repositoryId, connectionId }) => (connectionId ? { connectionId } : { repositoryId });
  const ticketFor = (known, action) => {
    const matching = known.tickets.filter((ticket) => ticket.action === action && ticket.validAt && !ticket.consumedAt);
    return recent(matching, { id: NOBODY, userId: USERS[0], repositoryId: NOBODY, connectionId: null, token: 'x' });
  };
  const ticketOnTarget = (action, key) => (known) => {
    const ticket = ticketFor(known, action);
    return [{ ...ticket, validAt: ticket.validAt ?? null }, ticket[key] ?? NOBODY];
  };
  const discordUser = () => ({ discordUserId: pick(DISCORD_USERS), discordUsername: `d${pick([1, 2, 3])}` });
  const requestCode = (isInvite) => (known) => {
    const matching = known.requests.filter(({ allowlistId }) => (allowlistId !== null) === (isInvite || chance(0.05)));
    return recent(matching, { code: 'unknown' }).code;
  };
  const invite = (known) => recent(known.issued.families, 'unknown');
  const login = (known) =>
    cookies({
      ...{ 'oidc-state': pick(['state', 'state', 'state', 'state', 'other']), 'oidc-code-verifier': 'verifier' },
      ...{ 'invite-code': maybe(() => pick(CODES), 0.6), 'discord-invite': maybe(() => requestCode(true)(known), 0.4) },
      ...{ 'family-invite': maybe(() => invite(known), 0.4), 'redirect-path': maybe(() => pick(['/x', '//evil'])) },
    });
  const thread = (known) => recent(known.threads, { id: NOBODY, threadId: 'none', freshdeskTicketId: 'none' });
  const device = () =>
    present({
      deviceCode: 'device',
      ...{
        connectionType: maybe(() => pick(['immich', 'restic', 'x'])),
        connectionName: maybe(() => pick(['nas', ' '])),
      },
    });
  const unsubscribeToken = () => (chance(0.9) ? signUnsubscribeToken(pick(EMAILS), 'secret') : 'forged');

  return {
    'announcements.list': (known) => [maybe(() => actAs(known), 0.8), { app: pick(['web', 'immich']) }],
    'apiTokens.list': onlyAuth,
    'apiTokens.create': (known) => {
      const scopes = ['repositories:write', 'repositories:read', 'account:read'].filter(() => chance(0.6));
      return [actAs(known), { name: 'CI', scopes, expiresAt: expiresAt() }];
    },
    'apiTokens.update': onOwned('apiTokens', () => ({ name: `name ${Math.floor(next() * 9)}` })),
    'apiTokens.rotate': onOwned('apiTokens', () => ({ expiresAt: expiresAt() })),
    'apiTokens.revoke': onOwned('apiTokens'),
    'apiTokens.authenticate': (known) => [recent(known.issued.apiTokens, 'fbt_unknown'), ip()],
    'auth.authenticate': (known) => {
      const { accessToken } = recent(known.sessions, { accessToken: 'unknown' });
      const secret = chance(0.4) ? recent(known.issued.apiTokens, 'fbt_unknown') : undefined;
      return [
        { ...cookies({ 'access-token': accessToken }), ...(secret && { authorization: `Bearer ${secret}` }) },
        ip(),
      ];
    },
    'auth.logout': onlyAuth,
    'auth.oidcAuthorize': () => pick([[], ['challenge', 'given']]),
    'auth.oidcCallback': (known) => [
      { originalUrl: '/api/auth/oidc/callback?state=state&code=1', headers: login(known) },
      client(),
    ],
    'auth.createTicket': (known) => {
      const isConnection = chance(0.35);
      const [auth, { id, worm }] = owned(known, isConnection ? known.connections : known.repositories);
      const action = worm && chance(0.7) ? 'repository.disable-worm' : 'repository.delete';
      return [auth, isConnection ? { action: 'connection.delete', connectionId: id } : { action, repositoryId: id }];
    },
    'auth.ticketCallback': (known) => {
      const pending = known.tickets.filter(({ validAt }) => validAt === null);
      const { oidcState } = recent(pending, { oidcState: 'unknown' });
      return [{ originalUrl: `/api/auth/ticket/callback?state=${oidcState}&code=1`, headers: {} }];
    },
    'auth.getTicket': (known) => {
      const open = known.tickets.filter(({ validAt, consumedAt }) => validAt && !consumedAt);
      const { id, token } = recent(open, { id: NOBODY, token: 'unknown' });
      return [id, cookies({ 'ticket-token': token })];
    },
    'auth.spendTicket': (known) => {
      const action = pick(['repository.delete', 'repository.disable-worm', 'connection.delete']);
      const ticket = ticketFor(known, action);
      return [action, target(ticket), ticket.id, cookies({ 'ticket-token': ticket.token })];
    },
    'auth.getOrCreateUser': (known) => [
      identity(random, known),
      ...[maybe(() => pick(CODES), 0.6), maybe(() => requestCode(true)(known), 0.3), maybe(() => invite(known), 0.4)],
    ],
    'auth.oidcDeviceAuthorize': () => [],
    'auth.oidcDeviceToken': () => [device(), client()],
    'auth.oidcDeviceIdentity': () => [{ deviceCode: 'device' }],
    'checkouts.startCheckout': (known) => [actAs(known), { country: pick(['US', 'FR', 'FR', 'KP']) }],
    'checkouts.pay': (known) => [{ ...actAs(known) }, { country: 'US', confirmationToken: 'ctoken' }, ip()],
    'checkouts.createManagementUrl': (known) => [pick(known.users).id],
    'checkouts.startPaymentMethod': onlyAuth,
    'checkouts.confirmIp': (known) => {
      const parts = [{}, { subject: pick(known.users).id }];
      return [Buffer.from(JSON.stringify(parts)).toString('base64url'), ip()];
    },
    'checkouts.retryPayment': (known) => [pick(known.users).id],
    'connections.list': onlyAuth,
    'connections.create': (known) => [actAs(known), { type: pick(['immich', 'restic']), name: pick(['nas', 'phone']) }],
    'connections.update': onOwned('connections', () => ({ name: pick(['new', 'Другой']) })),
    'connections.delete': onOwned('connections', () => chance(0.5)),
    'connections.deleteWithRepositories': ticketOnTarget('connection.delete', 'connectionId'),
    'connections.adopt': (known) => {
      const [auth, { id }] = owned(known, known.connections);
      const mine = known.repositories.filter(({ userId }) => userId === auth.id || chance(0.02));
      return [auth, id, { repositoryIds: mine.slice(-2).map((repository) => repository.id) }];
    },
    'discord.createLinkRequest': () => [discordUser()],
    'discord.getLinkRequest': (known) => [requestCode(false)(known)],
    'discord.confirmLinkRequest': (known) => [actAs(known), requestCode(false)(known)],
    'discord.getLink': () => [pick(DISCORD_USERS)],
    'discord.updateLinkUsername': () => [pick(DISCORD_USERS), { discordUsername: 'renamed' }],
    'discord.createInviteBatch': () => [
      { guildId: '1', channelId: '2', maxClaims: pick([1, 3]), createdByDiscordUserId: '4' },
    ],
    'discord.setInviteBatchMessage': (known) => [recent(known.batches, someone).id, { messageId: `3${pick([1, 2])}` }],
    'discord.createInvite': (known) => [
      present({ ...discordUser(), batchId: maybe(() => recent(known.batches, someone).id) }),
    ],
    'discord.listInviteBatches': () => [],
    'discord.getInviteBatch': (known) => [recent(known.batches, someone).id],
    'discord.getInvite': (known) => [requestCode(true)(known)],
    'discord.createTicket': (known) => [
      present({
        ...{ threadId: pick(THREADS), freshdeskTicketId: `f${Math.floor(next() * 50)}` },
        ...{ discordUserId: pick(DISCORD_USERS), staffThreadId: maybe(() => `s${Math.floor(next() * 50)}`) },
        ...{ userId: maybe(() => pick(known.users).id), lastMirroredMessageId: maybe(() => 'm1') },
      }),
    ],
    'discord.getTicketByThread': (known) => [thread(known).threadId],
    'discord.getTicketByFreshdeskId': (known) => [thread(known).freshdeskTicketId],
    'discord.listOpenTickets': () => [],
    'discord.updateTicket': (known) => [
      thread(known).id,
      present({
        emailSubscribed: maybe(() => chance(0.5)),
        lastMirroredMessageId: 'm2',
        closed: maybe(() => chance(0.5)),
      }),
    ],
    'discord.enableSupportMode': (known) => [thread(known).threadId, { discordUserId: pick(DISCORD_USERS) }],
    'discord.listSupportModeTickets': () => [],
    'discord.disableSupportMode': (known) => [thread(known).threadId],
    'discord.listPendingTesters': () => [],
    'discord.markTesterRoleGranted': () => [pick(DISCORD_USERS), { needsWelcome: chance(0.6) }],
    'discord.markTesterWelcomed': () => [pick(DISCORD_USERS)],
    'discord.getUserSummary': (known) => [chance(0.95) ? pick(known.users).id : NOBODY],
    'emailPreferences.getSubscription': () => [unsubscribeToken()],
    'emailPreferences.unsubscribe': () => [unsubscribeToken(), pick(['link', 'one-click'])],
    'emailPreferences.resubscribe': () => [unsubscribeToken()],
    'families.get': onlyAuth,
    'families.invite': (known) => [actAs(known), { email: pick([...EMAILS, 'friend@futo.org']) }],
    'families.revokeInvite': (known) => {
      const { id, billingAccountId } = recent(known.invites, someone);
      return [actAs(known, known.accounts.find((account) => account.id === billingAccountId)?.ownerId), id];
    },
    'families.preview': (known) => [invite(known)],
    'families.join': (known) => [actAs(known), invite(known)],
    'families.removeMember': (known) => {
      const { userId, billingAccountId } = pick(known.members.length > 0 ? known.members : [{ userId: NOBODY }]);
      const family = known.members.filter((member) => member.billingAccountId === billingAccountId);
      return [actAs(known, pick([...family, { userId }]).userId), userId];
    },
    'families.leave': (known) => {
      const joined = known.members.filter(({ userId, billingAccountId }) =>
        known.members.some((other) => other.billingAccountId === billingAccountId && other.userId !== userId),
      );
      return [actAs(known, joined.length > 0 && chance(0.8) ? pick(joined).userId : undefined)];
    },
    'groups.preview': () => [pick([...LINKS, ''])],
    'groups.join': (known) => [actAs(known), pick(LINKS)],
    'meta.getMeta': () => [],
    'metrics.submitBackupStart': onOwned('repositories'),
    'metrics.submitBackupEnd': onOwned('repositories', () => ({
      durationMs: pick([0, 59_999, 90_061_000]),
      status: pick(['complete', 'complete', 'warn', 'failed', 'cancelled', 'skipped']),
    })),
    'metrics.submitRepositorySize': onOwned('repositories', () => ({ sizeBytes: Math.floor(next() * 1e12) })),
    'metrics.submitStructuredLog': (known) => [actAs(known), { summary: 'done', data: { b: 1, a: [null] } }],
    'metrics.listHistory': onOwned('repositories', () => present({ limit: maybe(() => pick(['1', '3'])) })),
    'notifications.getSettings': onlyAuth,
    'notifications.updateDefaults': (known) => [actAs(known), preferences()],
    'notifications.updateConnection': onOwned('connections', preferences),
    'notifications.resetConnection': onOwned('connections'),
    'repositories.create': (known) => [
      actAs(known),
      present({
        name: pick(['r', 'Другой']),
        worm: chance(0.4),
        site: maybe(() => pick(['eu', 'us', 'us', 'nowhere'])),
      }),
    ],
    'repositories.get': onOwned('repositories'),
    'repositories.getAll': onlyAuth,
    'repositories.update': onOwned('repositories', () =>
      present({ name: maybe(() => 'renamed', 0.8), worm: maybe(() => chance(0.7)) }),
    ),
    'repositories.updateSchedule': onOwned('repositories', () => ({
      schedules: list(2, () => ({ cron: pick(['0 3 * * *', '*/5 * * * *']), timezone: pick(['UTC', 'Europe/Paris']) })),
      ...{ paused: chance(0.2), graceSeconds: pick([0, 60]) },
    })),
    'repositories.disableWorm': ticketOnTarget('repository.disable-worm', 'repositoryId'),
    'repositories.createUrl': onOwned('repositories'),
    'repositories.delete': ticketOnTarget('repository.delete', 'repositoryId'),
    'sessions.list': onlyAuth,
    'sessions.revoke': onOwned('sessions'),
    'sessions.revokeOtherWebSessions': onlyAuth,
    'supportLogs.createSession': (known) => [
      actAs(known),
      present({ jobId: 'j', jobName: 'Backup', includesPaths: chance(0.5), clientVersion: maybe(() => '1.2') }),
    ],
    'supportLogs.refreshToken': onOwned('supportSessions'),
    'supportLogs.recordStats': (known) => [
      recent(known.supportSessions, someone).id,
      {
        ...present({ lastBatchAt: maybe(() => '2026-03-10T10:00:00.5+02:00') }),
        ...{ reportId: pick(REPORTS), lines: 5, bytes: 2 ** 33, batches: 1, droppedLines: 0, finished: chance(0.2) },
      },
    ],
  };
};

const OFTEN = [
  ...['auth.oidcCallback', 'auth.oidcCallback', 'auth.oidcCallback', 'auth.oidcDeviceToken', 'auth.oidcDeviceToken'],
  ...['auth.createTicket', 'auth.createTicket', 'auth.createTicket', 'auth.ticketCallback', 'auth.ticketCallback'],
  ...['state.ticketOwner', 'state.ticketOwner', 'state.ticketOwner', 'families.revokeInvite'],
  ...['auth.getTicket', 'auth.getTicket', 'auth.spendTicket', 'auth.spendTicket', 'repositories.delete'],
  ...['repositories.disableWorm', 'repositories.disableWorm', 'connections.deleteWithRepositories'],
  ...['repositories.create', 'repositories.create', 'repositories.create', 'repositories.create'],
  ...['families.invite', 'families.invite', 'families.join', 'families.join', 'families.join', 'apiTokens.create'],
  ...['connections.create', 'discord.createLinkRequest', 'discord.createInvite', 'discord.confirmLinkRequest'],
  ...['state.identity', 'state.identity', 'state.identity', 'metrics.submitBackupEnd', 'supportLogs.createSession'],
  ...['families.removeMember', 'families.removeMember'],
];

// A DTO gives the keys of these answers their order.
const SERIALIZED = new Set(['auth.authenticate', 'checkouts.retryPayment', 'connections.list']);

// These two classes are private to their module, so the port cannot throw the same ones.
const PRIVATE = new Set(['FamilyInviteNotFoundException', 'TestingGroupInviteNotFoundException']);

const settle = async (work) => {
  try {
    return { returned: portrait(await work()) };
  } catch (error) {
    const { class: thrown, name, message, own } = portrait(error);
    const { node, line, file, routine, ...visible } = own;
    const isNamed = name === 'PostgresError' || PRIVATE.has(name);
    return { thrown: { class: isNamed ? name : thrown, name, message, own: visible } };
  }
};

const runStep = async (lane, call, parameters) => {
  const [service, method] = call.split('.');
  lane.log.length = 0;
  const outcome = await settle(() => lane.services[service][method](...parameters));
  await Promise.allSettled(lane.pending.splice(0));
  const { secret, inviteUrl } = outcome.returned ?? {};
  if (secret) {
    lane.state.issued.apiTokens.push(secret);
  }
  if (inviteUrl) {
    lane.state.issued.families.push(new URL(inviteUrl).searchParams.get('token'));
  }
  const seen = repeatable({ outcome, log: lane.log }, await readVerifiers(lane));
  return { ...seen, order: SERIALIZED.has(call) ? undefined : JSON.stringify(seen.outcome) };
};

const WRITTEN = [
  ...['apiTokens', 'auditLog', 'backupNotificationPreferences', 'billingAccountInvites', 'billingAccountMembers'],
  ...['billingAccountMemberHistory', 'billingAccounts', 'billingCheckouts', 'billingCustomers', 'billingSubscriptions'],
  ...['billingTaxEvidence', 'connectionBackupNotificationPreferences', 'connections', 'discordInviteBatches'],
  ...['discordLinkRequests', 'discordLinks', 'discordTicketFeatureGrants', 'discordTickets', 'emailSuppressions'],
  ...['inviteCodeRedemptions', 'repositories', 'repositoryMetrics', 'repositoryMetricsHistory'],
  ...['repositorySchedules', 'sessions', 'sessions', 'supportLogSessionReports', 'supportLogSessions'],
  ...['testingGroupMembers', 'tickets', 'tickets', 'userAllowlist', 'users', 'users'],
];

const pickFault = ({ pick }) => ({
  table: pick(WRITTEN),
  ...{ code: pick(['P0001', '40P01', '40P01', '40P01', '23503', '23505']), times: pick([1, 1, 2, 3, 99]) },
});

const tablesOf = async (db) => {
  const { rows } = await sql`select tablename as name from pg_tables where schemaname = 'public'
    and tablename not like 'kysely%' order by 1`.execute(db);
  return rows.map(({ name }) => name);
};

const reset = async ({ db, secrets, state }, seed) => {
  secrets.clear();
  const tables = await tablesOf(db);
  await sql`truncate ${sql.join(tables.map((name) => sql.table(name)))} cascade`.execute(db);
  await sql`alter sequence parity restart`.execute(db);
  await seedRows(db);
  Object.assign(state, providerState(), { counter: seed * 1_000_000 });
};

const dump = async (lane) => repeatable(await dumpTables(lane.db, await tablesOf(lane.db)), await readVerifiers(lane));

const authFor = (index) => ({
  ...{ id: USERS[index], sub: `sub-${index}`, name: 'Ada', email: EMAILS[index], sessionId: NOBODY },
  ...{ connectionId: null, apiTokenId: null, scopes: null },
  ...{ features: { families: true, 'connection-restic': true, billing: false } },
});
const newcomer = (index) => ({ sub: `new-${index}`, name: 'New', email: `new-${index}@futo.org` });
const times = (count, make) => Array.from({ length: count }, (_, index) => make(index));
const tokenOf = ({ inviteUrl }) => new URL(inviteUrl).searchParams.get('token');

const inviteTo = async ({ families }, owner, guest) =>
  tokenOf(await families.invite(authFor(owner), { email: `guest${guest}@futo.org` }));

const joinFamily = async (services, owner, guest) =>
  await services.families.join(authFor(guest), await inviteTo(services, owner, guest));

const confirmedTicket = async (lane, repositoryId) => {
  const { auth } = lane.services;
  await auth.createTicket(authFor(0), { action: 'repository.delete', repositoryId });
  const { rows } = await sql`select "oidcState" from tickets`.execute(lane.db);
  lane.state.claims = { sub: 'sub-0', email: 'e', auth_time: Math.floor(Date.now() / 1000) + 5 };
  const originalUrl = `/ticket/callback?code=1&state=${rows[0].oidcState}`;
  const { token, redirectTo } = await auth.ticketCallback({ originalUrl, headers: {} });
  return { id: redirectTo.split('/').at(-1), headers: { cookie: `yucca-ticket-token=${token}` } };
};

const createRepository = ({ repositories }) =>
  repositories.create(authFor(0), { name: 'photos', worm: false }).then(({ id }) => id);

/** Calls that want the same rows or locks at once. */
const RACES = {
  'one person signs up from eight devices': async ({ services }) =>
    times(8, () => () => services.auth.getOrCreateUser(newcomer(0), 'REUSE-0')),
  'six people use a code for two': async ({ services }) =>
    times(6, (index) => () => services.auth.getOrCreateUser(newcomer(index), 'REUSE-0')),
  'one ticket is spent eight times': async (lane) => {
    const repositoryId = await createRepository(lane.services);
    const { id, headers } = await confirmedTicket(lane, repositoryId);
    return times(8, () => () => lane.services.auth.spendTicket('repository.delete', { repositoryId }, id, headers));
  },
  'a repository is deleted five times': async ({ services }) => {
    const id = await createRepository(services);
    const ticket = { id: NOBODY, userId: USERS[0], validAt: null };
    return times(5, () => () => services.repositories.delete(ticket, id));
  },
  'an account asks for 56 API tokens': async ({ services }) =>
    times(
      56,
      (index) => () => services.apiTokens.create(authFor(0), { name: `${index}`, scopes: [], expiresAt: null }),
    ),
  'one API token is rotated, revoked and used': async ({ services }) => {
    const { token, secret } = await services.apiTokens.create(authFor(0), { name: 'a', scopes: [], expiresAt: null });
    // The original too refuses a sign-in whose query arrives after the first rotation, in about 3 of 100 rounds.
    const signIn = async () => {
      const { thrown } = await settle(() => services.apiTokens.authenticate(secret, '::1'));
      if (thrown && thrown.message !== 'Invalid API token') {
        throw new Error(thrown.message);
      }
    };
    return [
      ...times(4, () => signIn),
      ...times(4, () => () => services.apiTokens.rotate(authFor(0), token.id, { expiresAt: null })),
    ];
  },
  'four people join through one invite': async ({ services }) => {
    const token = await inviteTo(services, 0, 1);
    await Promise.all(times(4, (index) => services.families.get(authFor(index + 1))));
    return times(4, (index) => () => services.families.join(authFor(index + 1), token));
  },
  'one person joins with one invite five times': async ({ services }) => {
    const token = await inviteTo(services, 0, 1);
    return times(5, () => () => services.families.join(authFor(1), token));
  },
  'one person joins two families': async ({ services }) => {
    const tokens = [await inviteTo(services, 0, 1), await inviteTo(services, 2, 1)];
    return tokens.map((token) => () => services.families.join(authFor(1), token));
  },
  'two owners join the family of each other': async ({ services }) => {
    const tokens = [await inviteTo(services, 1, 0), await inviteTo(services, 0, 1)];
    return tokens.map((token, index) => () => services.families.join(authFor(index), token));
  },
  'a member leaves while the owner removes them': async ({ services }) => {
    await joinFamily(services, 0, 1);
    return times(
      6,
      (index) => () =>
        index % 2 ? services.families.leave(authFor(1)) : services.families.removeMember(authFor(0), USERS[1]),
    );
  },
  'one address is invited six times': async ({ services }) =>
    times(6, () => () => services.families.invite(authFor(0), { email: 'friend@futo.org' })),
  'one invite is revoked five times': async ({ services }) => {
    const { invite } = await services.families.invite(authFor(0), { email: 'friend@futo.org' });
    return times(5, () => () => services.families.revokeInvite(authFor(0), invite.id));
  },
  'six members claim a batch for two': async ({ services }) => {
    const batch = { guildId: '1', channelId: '2', maxClaims: 2, createdByDiscordUserId: '4' };
    const { id: batchId } = await services.discord.createInviteBatch(batch);
    return DISCORD_USERS.map(
      (discordUserId) => () => services.discord.createInvite({ discordUserId, discordUsername: 'd', batchId }),
    );
  },
  'four accounts confirm one link': async ({ services }) => {
    const request = { discordUserId: DISCORD_USERS[0], discordUsername: 'd' };
    const { code } = await services.discord.createLinkRequest(request);
    return times(4, (index) => () => services.discord.confirmLinkRequest(authFor(index), code));
  },
  'five people use a group link for two': async ({ services }) =>
    times(5, (index) => () => services.groups.join(authFor(index), LINKS[0])),
  'one account opens five checkouts': async ({ services }) =>
    times(5, () => () => services.checkouts.startCheckout(authFor(0), { country: 'FR' })),
  'one account pays four times': async ({ services }) =>
    times(4, () => () => services.checkouts.pay(authFor(0), { country: 'US', confirmationToken: 't' }, '::1')),
  'five accounts open a checkout': async ({ services }) =>
    times(5, (index) => () => services.checkouts.startCheckout(authFor(index), { country: 'FR' })),
  'an account pays while it joins a family': async ({ services }) => {
    const token = await inviteTo(services, 0, 1);
    await services.checkouts.pay(authFor(1), { country: 'US', confirmationToken: 't' }, '::1');
    return times(
      4,
      (index) => () =>
        index % 2
          ? services.families.join(authFor(1), token)
          : services.checkouts.startCheckout(authFor(1), { country: 'FR' }),
    );
  },
  'one report arrives five times': async ({ services }) => {
    const job = { jobId: 'j', jobName: 'Backup', includesPaths: false };
    const { id } = await services.supportLogs.createSession(authFor(0), job);
    const report = { reportId: REPORTS[0], lines: 5, bytes: 7, batches: 1, droppedLines: 0, finished: false };
    return times(5, () => () => services.supportLogs.recordStats(id, report));
  },
  'one repository finishes six backups': async ({ services }) => {
    const id = await createRepository(services);
    await services.metrics.submitBackupStart(authFor(0), id);
    return times(6, () => () => services.metrics.submitBackupEnd(authFor(0), id, { status: 'warn', durationMs: 5 }));
  },
};

const TOTALS = sql`select jsonb_build_object(
  'accounts', (select count(*) from "billingAccounts"),
  'activeInvites', (select count(*) from "billingAccountInvites" where "acceptedAt" is null and "revokedAt" is null),
  'apiTokens', (select count(*) from "apiTokens"),
  'audits', (select count(*) from "auditLog"),
  'checkouts', (select count(*) from "billingCheckouts"),
  'customers', (select count(*) from "billingCustomers"),
  'evidence', (select count(*) from "billingTaxEvidence"),
  'families', (select jsonb_agg(size order by size) from
    (select count(*) as size from "billingAccountMembers" group by "billingAccountId") sizes),
  'groupMembers', (select count(*) from "testingGroupMembers"),
  'history', (select jsonb_agg("backupStatus" order by "backupStatus") from "repositoryMetricsHistory"),
  'links', (select count(*) from "discordLinks"),
  'reported', (select jsonb_agg("lineCount") from "supportLogSessions"),
  'redemptions', (select count(*) from "inviteCodeRedemptions"),
  'repositories', (select count(*) from repositories),
  'spentTickets', (select count(*) from tickets where "consumedAt" is not null),
  'subscriptions', (select count(*) from "billingSubscriptions"),
  'users', (select count(*) from users)
) as totals`;

const UUID = /[\da-f]{8}-[\da-f-]{27}/g;

const race = async (lane, prepare) => {
  const calls = await prepare(lane);
  Object.assign(lane.state, { delay: 3, busiest: 0 });
  const outcomes = await Promise.all(calls.map((call) => settle(call)));
  await Promise.allSettled(lane.pending.splice(0));
  lane.state.delay = 0;
  const { rows } = await TOTALS.execute(lane.db);
  const messages = outcomes.map(({ thrown }) => (thrown ? `${thrown.name}: ${thrown.message}` : 'returned'));
  return {
    messages: messages.map((message) => message.replaceAll(UUID, 'id')).sort(),
    isParallel: lane.state.busiest > 1,
    totals: rows[0].totals,
  };
};

describe('user-facing services on their repositories and PostgreSQL', () => {
  const lanes = [];
  const succeeded = new Map();
  const failed = new Set();
  const faulted = new Set();
  const initial = [{ ...env }, { ...apiEnv }];

  beforeAll(async () => {
    Object.assign(env, {
      ...{ EMAIL_UNSUBSCRIBE_SECRET: 'secret', BILLING_STARTS_AT: new Date(START - 5 * DAY) },
      ...{ BILLING_RETURN_URL: 'https://futo.example/billing', BILLING_SELF_MANAGED_COUNTRIES: ['US'] },
    });
    Object.assign(apiEnv, { SUPPORT_LOGS_URL: 'https://logs.example/' });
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
    Object.assign(env, initial[0]);
    Object.assign(apiEnv, initial[1]);
    await Promise.all(lanes.map(({ drop }) => drop()));
    await lanes[0]?.locks.destroy();
  });

  it.each(PROGRAMS)(
    'answers, calls, logs and writes like the original for the random program %i',
    async (seed) => {
      stopDate(START);
      await Promise.all(lanes.map((lane) => reset(lane, seed)));
      const random = chooser(randomSource(seed));
      const changes = stateSteps(random);
      const calls = serviceSteps(random);
      const names = [...Object.keys(changes), ...Object.keys(calls), ...OFTEN, ...OFTEN];

      for (let index = 0; index < STEPS; index++) {
        const call = random.pick(names);
        const known = await readKnown(lanes[0]);
        if (call in changes) {
          const change = changes[call](known);
          await Promise.all(lanes.map((lane) => change(lane)));
        } else {
          const parameters = calls[call](known);
          const fault = random.chance(0.2) ? pickFault(random) : undefined;
          const removals = fault ? await Promise.all(lanes.map(({ db }) => injectFault(db, fault))) : [];
          const [expected, ...actual] = await Promise.all(lanes.map((lane) => runStep(lane, call, parameters)));
          await Promise.all(removals.map((remove) => remove()));
          for (const seen of actual) {
            expect([index, call, parameters, fault, seen]).toStrictEqual([index, call, parameters, fault, expected]);
          }
          if (fault && JSON.stringify(expected).includes('injected fault')) {
            faulted.add(call);
          } else if (expected.outcome.thrown) {
            failed.add(expected.outcome.thrown.message);
          } else {
            succeeded.set(call, (succeeded.get(call) ?? 0) + 1);
          }
        }
        if (index % 50 === 0 || index === STEPS - 1) {
          const [expected, ...actual] = await Promise.all(lanes.map((lane) => dump(lane)));
          for (const seen of actual) {
            expect([index, call, seen]).toStrictEqual([index, call, expected]);
          }
        }
        jest.setSystemTime(Date.now() + random.pick([0, 1000, 1000, 1000, MINUTE]));
      }
    },
    300_000,
  );

  it.each(Object.entries(RACES))(
    'ends like the original when %s',
    async (_, prepare) => {
      for (let round = 1; round <= RACE_ROUNDS; round++) {
        stopDate(START);
        await Promise.all(lanes.map((lane) => reset(lane, round)));
        const [expected, ...actual] = await Promise.all(lanes.map((lane) => race(lane, prepare)));
        for (const seen of actual) {
          expect(seen).toStrictEqual(expected);
        }
      }
    },
    RACE_ROUNDS * 40_000,
  );

  it('interrupted methods in the middle of their work', () => {
    expect([...faulted]).toEqual(
      expect.arrayContaining(['auth.createTicket', 'auth.oidcCallback', 'families.invite', 'families.join']),
    );
  });

  it('gave every method work that succeeds', () => {
    const missing = Object.keys(serviceSteps(chooser(randomSource(1)))).filter((call) => !succeeded.has(call));
    expect(missing).toEqual([]);
    expect([...failed]).toEqual(
      expect.arrayContaining([
        ...['Account is disabled', 'You are already in this family', 'The family owner cannot be removed'],
        ...['Leave your current family before joining another', 'Invalid API token', 'API token has expired'],
        ...['Refusing to disable write-only on repository, use DELETE /repository/:id/worm', 'ALREADY_LINKED'],
        ...['Confirmation flow has expired', 'Signed in as a different account', "Unknown site 'nowhere'"],
      ]),
    );
  });
});
