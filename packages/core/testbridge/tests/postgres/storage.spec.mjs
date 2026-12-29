import { jest } from '@jest/globals';
import { BackupNotificationRepository as OriginalNotifications } from '@oracle/repositories/backupNotification.repository.ts';
import { ConnectionRepository as OriginalConnections } from '@oracle/repositories/connection.repository.ts';
import { ConnectionMetricsRepository as OriginalConnectionMetrics } from '@oracle/repositories/connectionMetrics.repository.ts';
import { MeterRepository as OriginalMeter } from '@oracle/repositories/meter.repository.ts';
import { RepositoryRepository as OriginalRepositories } from '@oracle/repositories/repository.repository.ts';
import { RepositoryMetricsRepository as OriginalMetrics } from '@oracle/repositories/repositoryMetrics.repository.ts';
import { RepositoryMetricsHistoryRepository as OriginalHistory } from '@oracle/repositories/repositoryMetricsHistory.repository.ts';
import { RepositoryScheduleRepository as OriginalSchedules } from '@oracle/repositories/repositorySchedule.repository.ts';
import { SupportLogSessionRepository as OriginalSupportLogs } from '@oracle/repositories/supportLogSession.repository.ts';
import { inspect } from 'node:util';
import { BackupNotificationRepository } from 'src/repositories/backupNotification.repository.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { ConnectionMetricsRepository } from 'src/repositories/connectionMetrics.repository.js';
import { MeterRepository } from 'src/repositories/meter.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { RepositoryMetricsRepository } from 'src/repositories/repositoryMetrics.repository.js';
import { RepositoryMetricsHistoryRepository } from 'src/repositories/repositoryMetricsHistory.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { SupportLogSessionRepository } from 'src/repositories/supportLogSession.repository.js';
import { stopDate } from '../../js/clock.mjs';
import { dumpTables, makeRepeatable, openDatabase } from '../../js/postgres.mjs';
import { randomSource } from '../../js/random.mjs';

const STEPS = 900;
const START = Date.UTC(2026, 0, 1);
const TABLES = [
  'users',
  'connections',
  'repositories',
  'repositoryMetrics',
  'repositoryMetricsHistory',
  'repositoryMeter',
  'repositoryMeterHistory',
  'repositorySchedules',
  'backupNotificationPreferences',
  'connectionBackupNotificationPreferences',
  'connectionMetrics',
  'supportLogSessions',
  'supportLogSessionReports',
  'auditLog',
];

const original = {
  repositories: OriginalRepositories,
  connections: OriginalConnections,
  metrics: OriginalMetrics,
  history: OriginalHistory,
  schedules: OriginalSchedules,
  notifications: OriginalNotifications,
  connectionMetrics: OriginalConnectionMetrics,
  supportLogs: OriginalSupportLogs,
  meter: OriginalMeter,
};
const ported = {
  repositories: RepositoryRepository,
  connections: ConnectionRepository,
  metrics: RepositoryMetricsRepository,
  history: RepositoryMetricsHistoryRepository,
  schedules: RepositoryScheduleRepository,
  notifications: BackupNotificationRepository,
  connectionMetrics: ConnectionMetricsRepository,
  supportLogs: SupportLogSessionRepository,
  meter: MeterRepository,
};

const uuid = (kind, index) => `${kind}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const pool = (kind, size) => Array.from({ length: size }, (_, index) => uuid(kind, index));
const users = pool('a', 3);
const repositoryIds = pool('b', 8);
const sessionIds = pool('c', 4);
const reportIds = pool('d', 6);
const names = ['Photos', 'photos', '100%_a\\b', 'éA', 'zebra', "O'Brien"];
const statuses = ['incomplete', 'complete', 'warn', 'failed', 'cancelled', 'skipped'];

const DESTRUCTIVE = new Set(['connections.delete', 'connections.deleteWithRepositories', 'repositories.delete']);

const HOSTILE = {
  texts: ['', 'a\0b', '😀 \u202E', 'x'.repeat(5000), '\uFEFF ', "'; --", '$1', '{}', 'null'],
  numbers: [Number.NaN, Infinity, -Infinity, -1, -0, 0.1, 1.5, 2 ** 31, 2 ** 53, 2 ** 63, 1e21, 1e-7],
  dates: [-62_135_596_800_001, -62_135_596_800_000, -1, 0, 253_402_300_800_000, 8_640_000_000_000_000],
  cursors: ['', '0000-01-01T00:00:00Z', '0001-01-01T00:00:00Z', '+010000-01-01T00:00:00Z', '2026', '1', '2026-02-30'],
};

const disguise = (id, pick) =>
  pick([id.toUpperCase(), `{${id}}`, id.replaceAll('-', ''), ` ${id}`, `${id}\n`, '', '\0']);

const program = (seed, connectionIds, hostility = 0) => {
  const { next, pick: pickAny, list } = randomSource(seed);
  const pick = (choices) => {
    const picked = pickAny(choices);
    const isHostile = next() < hostility;
    if (isHostile && typeof picked === 'number') {
      return pickAny(HOSTILE.numbers);
    }
    return isHostile && names.includes(picked) ? pickAny(HOSTILE.texts) : picked;
  };
  const maybe = (value, chance = 0.5) => (next() < chance ? value() : undefined);
  const orInvalid = (choices) => {
    if (next() < hostility / 2) {
      return disguise(pick(choices), pickAny);
    }
    return next() < 0.04 ? pick(['nope', uuid('f', 99)]) : pick(choices);
  };
  const connection = () => orInvalid(connectionIds);
  const repository = () => orInvalid(repositoryIds);
  const user = () => orInvalid(users);
  const date = () => new Date(next() < hostility / 2 ? pickAny(HOSTILE.dates) : START + Math.floor(next() * 12) * 500);
  const bytes = () => pick([0, 1, 1024, 2 ** 40, Number.MAX_SAFE_INTEGER]);
  const present = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
  const audit = () => ({
    action: 'repository.delete',
    userId: pick([user(), null]),
    detail: { ticket: { id: 't', validAt: date() }, bytes: bytes(), text: pick(names), nested: [null, { a: 1.5 }] },
  });
  const preferences = () =>
    present({
      onSuccess: next() < 0.5,
      onWarning: next() < 0.5,
      onFailure: next() < 0.5,
      frequency: pick(['every', 'change']),
      onOverdue: maybe(() => next() < 0.5),
      overdueGraceHours: maybe(() => pick([0, 24, 1.5])),
    });
  const entry = () =>
    present({
      repositoryId: repository(),
      createdAt: maybe(date),
      sizeBytes: maybe(bytes),
      started: maybe(date),
      backup: maybe(date),
      backupStatus: maybe(() => pick(statuses), 0.8),
      backupDuration: maybe(() => Math.floor(next() * 5000)),
    });
  const listed = () => ({
    cursor: maybe(repository, 0.3),
    limit: pick([0, 1, 2, 3, 50]),
    sort: pick(['name', 'size', 'lastBackup']),
    order: pick(['asc', 'desc']),
    userId: maybe(user, 0.1),
    q: maybe(() => pick(['photo', '%', '_', '\\', 'É', 'example.com', '']), 0.1),
    connectionType: maybe(() => pick(['immich', 'restic']), 0.1),
    siteCode: maybe(() => pick(['local', 'eu']), 0.1),
    worm: maybe(() => next() < 0.5, 0.1),
    status: maybe(() => pick([...statuses, 'none', 'bogus']), 0.1),
  });
  const calls = {
    'repositories.create': () => [
      present({
        id: pick(repositoryIds),
        userId: user(),
        connectionId: connection(),
        name: pick(names),
        worm: maybe(() => next() < 0.5),
        siteCode: maybe(() => pick(['local', 'eu'])),
        storageClusterCode: maybe(() => pick(['local-dev', 'eu-1'])),
      }),
    ],
    'repositories.getStorageByUser': () => [user()],
    'repositories.getAll': () => [],
    'repositories.get': () => [repository()],
    'repositories.find': () => [repository()],
    'repositories.getByUser': () => [user()],
    'repositories.list': () => [listed()],
    'repositories.statsByConnectionType': () => [],
    'repositories.siteCodes': () => [],
    'repositories.getWithOwner': () => [repository()],
    'repositories.update': () => [
      repository(),
      present({ name: maybe(() => pick(names)), worm: maybe(() => next() < 0.5) }),
    ],
    'repositories.disableWorm': () => [repository(), audit()],
    'repositories.recordFinalMeterReadings': () => [list(3, repository)],
    'repositories.delete': () => [repository(), audit()],
    'repositories.getByIds': () => [list(4, repository)],
    'repositories.reparent': () => [list(2, repository), connection()],
    'connections.create': () => [{ userId: user(), type: pick(['immich', 'restic']), name: pick(names) }],
    'connections.getById': () => [connection()],
    'connections.getByUser': () => [user()],
    'connections.getByUserWithRepositoryCounts': () => [user()],
    'connections.getByUserTypeClientName': () => [user(), 'restic', pick(names)],
    'connections.getOrCreateDefault': () => [user()],
    'connections.getOrCreateByType': () => [user(), pick(['immich', 'restic', 'other']), pick(names)],
    'connections.touchLastSeen': () => [connection()],
    'connections.update': () => [connection(), present({ name: maybe(() => pick(names), 0.8) })],
    'connections.delete': () => [connection()],
    'connections.hasWriteOnceRepositories': () => [connection()],
    'connections.deleteWithRepositories': () => {
      const entries = audit();
      return [connection(), (repositories) => repositories.map(({ id }) => ({ ...entries, detail: { id } }))];
    },
    'metrics.save': () => [
      repository(),
      present({
        sizeBytes: maybe(bytes),
        lastStarted: maybe(date),
        lastBackup: maybe(date),
        lastBackupDuration: maybe(() => Math.floor(next() * 5000)),
        lastBackupStatus: maybe(() => pick(statuses)),
        lastSuccessfulBackup: maybe(date),
      }),
    ],
    'metrics.get': () => [repository()],
    'history.create': () => [entry()],
    'history.recordOutcome': () => [entry()],
    'history.list': () => [
      present({
        repositoryId: repository(),
        limit: pick([0, 1, 2, 50]),
        cursor: maybe(() =>
          next() < hostility
            ? pickAny(HOSTILE.cursors)
            : pick([date().toISOString(), '2026-01-01T00:00:01+01:00', '2026-01-01 00:00:02', 'soon']),
        ),
      }),
    ],
    'schedules.save': () => [
      repository(),
      {
        schedules: list(2, () => ({ cron: '0 2 * * *', timezone: pick(['UTC', 'Europe/Paris']) })),
        paused: next() < 0.3,
        graceSeconds: pick([0, 60, 2 ** 31]),
      },
    ],
    'schedules.getOverdueCandidates': () => [],
    'schedules.getUnannouncedOverdue': () => [],
    'schedules.countAttemptsSince': () => [repository(), date()],
    'schedules.markOverdue': () => [repository(), date(), pick([date(), new Date(START + 1e9)])],
    'schedules.markAnnounced': () => [list(3, repository)],
    'schedules.clearOverdue': () => [repository()],
    'notifications.getDefaults': () => [user()],
    'notifications.saveDefaults': () => [user(), preferences()],
    'notifications.getConnectionOverrides': () => [user()],
    'notifications.saveConnectionOverride': () => [connection(), preferences()],
    'notifications.deleteConnectionOverride': () => [connection()],
    'notifications.getRecipient': () => [repository()],
    'connectionMetrics.getRollups': () => [],
    'connectionMetrics.upsert': () => [
      {
        connectionId: connection(),
        sizeBytes: bytes(),
        objectCount: bytes(),
        billableBytes: bytes(),
        repositoryCount: pick([0, 3, 0.5]),
      },
    ],
    'supportLogs.create': () => [
      present({
        id: pick(sessionIds),
        userId: user(),
        connectionId: pick([connection(), null]),
        jobId: 'j1',
        jobName: pick(names),
        includesPaths: next() < 0.5,
        clientVersion: maybe(() => '1.2.3'),
      }),
    ],
    'supportLogs.getById': () => [pick(sessionIds)],
    'supportLogs.getByUser': () => (next() < 0.5 ? [user()] : [user(), pick([0, 1, 2])]),
    'supportLogs.addStats': () => [
      orInvalid(sessionIds),
      pick(reportIds),
      present({
        lines: bytes(),
        bytes: pick([1, 2]),
        batches: 1,
        droppedLines: 0,
        lastBatchAt: maybe(date),
        finished: next() < 0.2,
      }),
    ],
    'meter.record': () => [
      repository(),
      { sizeBytes: bytes(), objectCount: bytes(), storageClusterCode: pick(['local-dev', 'eu-1']) },
    ],
  };
  const frequent = [
    'repositories.create',
    'repositories.list',
    'metrics.save',
    'history.create',
    'history.create',
    'history.list',
    'schedules.save',
    'schedules.markOverdue',
  ];
  const choices = [...Object.keys(calls), ...frequent, ...frequent];
  return Array.from({ length: STEPS }, () => {
    const chosen = pick(choices);
    const call = DESTRUCTIVE.has(chosen) && next() < 0.9 ? 'repositories.create' : chosen;
    return [call, calls[call]()];
  });
};

const seedRows = async (db) => {
  for (const [index, id] of users.entries()) {
    const disabled = index === 2;
    await db
      .insertInto('users')
      .values({ id, sub: `sub-${index}`, name: names[index], email: `User${index}@example.com`, disabled })
      .execute();
  }
  const connectionIds = pool('e', 5);
  for (const [index, id] of connectionIds.entries()) {
    const name = names[index % 4];
    const type = index % 2 ? 'restic' : 'immich';
    await db
      .insertInto('connections')
      .values({ id, userId: users[index % 3], type, name, clientName: name, createdAt: new Date(START) })
      .execute();
  }
  return connectionIds;
};

// These statements have no `order by`, so two databases with the same rows may answer in another order.
const UNORDERED = new Set([
  'connectionMetrics.getRollups',
  'repositories.getAll',
  'repositories.getByIds',
  'repositories.getByUser',
  'repositories.getStorageByUser',
]);

/** `insert into … select` writes its rows in the order of an unordered scan, which decides who gets which generated id. */
const dumpRows = async (db) => {
  const dump = await dumpTables(db, TABLES);
  const history = dump.repositoryMeterHistory.map(({ id, ...row }) => JSON.stringify(row));
  return { ...dump, repositoryMeterHistory: history.sort() };
};

const isWriteResult = (value) => /^(Insert|Update|Delete)Result$/.test(value?.constructor?.name);

/** Only `coalesce("finishedAt", now())` still reads the clock of the server. */
const withoutServerTime = (value) => {
  if (value instanceof Date) {
    return value.getTime() > START + 1e10 ? 'server time' : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => withoutServerTime(item));
  }
  if (value?.constructor === Object) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutServerTime(item)]));
  }
  return typeof value === 'string' && Date.parse(value) > START + 1e10 ? 'server time' : value;
};

const run = async (repositories, [call, parameters]) => {
  const [name, method] = call.split('.');
  try {
    const value = await repositories[name][method](...parameters);
    if (UNORDERED.has(call)) {
      return { value: value.map((row) => JSON.stringify(row)).sort() };
    }
    const seen = withoutServerTime(Array.isArray(value) && value.some(isWriteResult) ? undefined : value);
    return { value: seen, shown: inspect(seen, { depth: Infinity }) };
  } catch (error) {
    const { node, line, ...fields } = error;
    return { error: { name: error.name, message: error.message, ...fields } };
  }
};

describe('storage repositories on PostgreSQL', () => {
  const lanes = [];
  const succeeded = new Set();
  const continued = [];

  beforeAll(async () => {
    for (const [classes, isNative] of [
      [original, false],
      [ported, false],
      [ported, true],
    ]) {
      const database = await openDatabase();
      const db = isNative ? database.name : database.db;
      const entries = Object.entries(classes).map(([name, Repository]) => [name, new Repository(db)]);
      lanes.push({ ...database, repositories: Object.fromEntries(entries) });
      await makeRepeatable(database.db);
    }
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    await Promise.all(lanes.map(({ drop }) => drop()));
  });

  it.each([...[1, 2, 3, 4, 5, 6].map((seed) => [seed, 0]), ...[7, 8, 9, 10, 11, 12].map((seed) => [seed, 0.15])])(
    'gives the results, errors and rows of the original for the random program %i with hostility %f',
    async (seed, hostility) => {
      stopDate(START + 4000);
      let connectionIds;
      for (const { db } of lanes) {
        await db.deleteFrom('auditLog').execute();
        await db.deleteFrom('repositoryMeterHistory').execute();
        await db.deleteFrom('repositories').execute();
        await db.deleteFrom('connections').execute();
        await db.deleteFrom('users').execute();
        connectionIds = await seedRows(db);
      }
      const failures = new Set();
      for (const [index, step] of program(seed, connectionIds, hostility).entries()) {
        const [expected, ...actual] = await Promise.all(lanes.map(({ repositories }) => run(repositories, step)));
        expect([index, step, ...actual]).toStrictEqual([index, step, expected, expected]);
        if (expected.error) {
          failures.add(expected.error.code);
        } else {
          succeeded.add(step[0]);
          if (expected.value?.nextCursor) {
            continued.push(step[0]);
          }
        }
        jest.setSystemTime(Date.now() + 250 * (index % 2));
      }
      const [expected, ...actual] = await Promise.all(lanes.map(({ db }) => dumpRows(db)));
      for (const dump of actual) {
        expect(withoutServerTime(dump)).toStrictEqual(withoutServerTime(expected));
      }
      expect([...failures]).toEqual(expect.arrayContaining(['22P02', '23503', '23505']));
    },
    120_000,
  );

  it('saw lists that go on after the first page', () => {
    for (const list of ['repositories.list', 'history.list']) {
      expect([list, continued.filter((call) => call === list).length > 20]).toEqual([list, true]);
    }
  });

  it('gave every method work that succeeds', () => {
    const methods = Object.entries(ported).flatMap(([name, { prototype }]) =>
      Object.getOwnPropertyNames(prototype).map((method) => `${name}.${method}`),
    );
    const isPrivate = /\.(constructor|select|selectScheduled|incrementStats)$/;
    expect([...succeeded].sort()).toEqual(methods.filter((method) => !isPrivate.test(method)).sort());
  });
});
