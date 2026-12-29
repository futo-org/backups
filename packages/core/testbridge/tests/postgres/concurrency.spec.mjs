import { ConnectionRepository as OriginalConnections } from '@oracle/repositories/connection.repository.ts';
import { MeterRepository as OriginalMeter } from '@oracle/repositories/meter.repository.ts';
import { RepositoryRepository as OriginalRepositories } from '@oracle/repositories/repository.repository.ts';
import { RepositoryMetricsRepository as OriginalMetrics } from '@oracle/repositories/repositoryMetrics.repository.ts';
import { RepositoryMetricsHistoryRepository as OriginalHistory } from '@oracle/repositories/repositoryMetricsHistory.repository.ts';
import { RepositoryScheduleRepository as OriginalSchedules } from '@oracle/repositories/repositorySchedule.repository.ts';
import { StorageCreditRepository as OriginalCredits } from '@oracle/repositories/storageCredit.repository.ts';
import { SupportLogSessionRepository as OriginalSupportLogs } from '@oracle/repositories/supportLogSession.repository.ts';
import { sql } from 'kysely';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { MeterRepository } from 'src/repositories/meter.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { RepositoryMetricsRepository } from 'src/repositories/repositoryMetrics.repository.js';
import { RepositoryMetricsHistoryRepository } from 'src/repositories/repositoryMetricsHistory.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { SupportLogSessionRepository } from 'src/repositories/supportLogSession.repository.js';
import { openDatabase } from '../../js/postgres.mjs';

const id = (kind) => `${kind}0000000-0000-4000-8000-000000000000`;
const [user, connection, repository, session] = ['a', 'b', 'c', 'd'].map((kind) => id(kind));
const audit = { action: 'repository.delete', userId: user, detail: {} };
const stats = { lines: 1, bytes: 2, batches: 1, droppedLines: 0, lastBatchAt: new Date(5), finished: false };
const CREDIT_DAY = Date.UTC(2026, 2, 3);
const meterOf = (offset) => ({
  ...{ userId: user, day: new Date(CREDIT_DAY + offset * 86_400_000), userIds: [user], excessBytes: 9e12 },
});
const reading = { sizeBytes: 1, objectCount: 1, storageClusterCode: 'x' };

const LOCKS = ['for update', 'for no key update', 'for share', 'for key share'];
const ROWS = {
  users: user,
  connections: connection,
  repositories: repository,
  repositorySchedules: repository,
  repositoryMetrics: repository,
  repositoryMeter: repository,
  supportLogSessions: session,
  storageCredits: id('f'),
};
const WORK = {
  'connections.deleteWithRepositories': ({ connections }) =>
    connections.deleteWithRepositories(connection, (rows) => rows.map(() => audit)),
  'connections.delete': ({ connections }) => connections.delete(connection),
  'connections.touchLastSeen': ({ connections }) => connections.touchLastSeen(connection),
  'repositories.delete': ({ repositories }) => repositories.delete(repository, audit),
  'repositories.disableWorm': ({ repositories }) => repositories.disableWorm(repository, audit),
  'history.create': ({ history }) => history.create({ repositoryId: repository }),
  'history.recordOutcome': ({ history }) => history.recordOutcome({ repositoryId: repository, backupStatus: 'warn' }),
  'metrics.save': ({ metrics }) => metrics.save(repository, { sizeBytes: 5 }),
  'meter.record': ({ meter }) => meter.record(repository, reading),
  'schedules.markOverdue': ({ schedules }) => schedules.markOverdue(repository, new Date(1), new Date(2e12)),
  'schedules.clearOverdue': ({ schedules }) => schedules.clearOverdue(repository),
  'credits.record': ({ credits }) => credits.record(meterOf(0)),
  'credits.revoke': ({ credits }) => credits.revoke(user, id('f'), 'staff'),
  'supportLogs.addStats': ({ supportLogs }) => supportLogs.addStats(session, id('e'), stats),
};

const settled = (work) =>
  work.then(
    () => 'done',
    ({ message }) => message,
  );

const describeError = ({ name, message, code }) => ({ error: { name, message, code } });

describe('storage repositories under concurrency', () => {
  let database;
  let implementations;

  beforeAll(async () => {
    database = await openDatabase();
    const { db, name } = database;
    const ported = (handle) => ({
      connections: new ConnectionRepository(handle),
      repositories: new RepositoryRepository(handle),
      history: new RepositoryMetricsHistoryRepository(handle),
      metrics: new RepositoryMetricsRepository(handle),
      schedules: new RepositoryScheduleRepository(handle),
      supportLogs: new SupportLogSessionRepository(handle),
      credits: new StorageCreditRepository(handle),
      meter: new MeterRepository(handle),
    });
    implementations = {
      original: {
        connections: new OriginalConnections(db),
        repositories: new OriginalRepositories(db),
        history: new OriginalHistory(db),
        metrics: new OriginalMetrics(db),
        schedules: new OriginalSchedules(db),
        supportLogs: new OriginalSupportLogs(db),
        credits: new OriginalCredits(db),
        meter: new OriginalMeter(db),
      },
      bridged: ported(db),
      native: ported(name),
    };
  }, 60_000);

  afterAll(() => database.drop());

  beforeEach(() => reset());

  const reset = async (call) => {
    const { db } = database;
    await sql`truncate users, connections, repositories, "auditLog", "repositoryMeterHistory" cascade`.execute(db);
    const owner = { userId: user };
    await db.insertInto('users').values({ id: user, sub: 's', name: 'n', email: 'e@example.com' }).execute();
    await db
      .insertInto('connections')
      .values({ ...owner, id: connection, type: 'immich', name: 'n', clientName: 'n' })
      .execute();
    await db
      .insertInto('repositories')
      .values({ ...owner, id: repository, connectionId: connection, name: 'n', worm: true })
      .execute();
    await db
      .insertInto('repositorySchedules')
      .values({
        repositoryId: repository,
        schedules: sql`'[]'`,
        paused: false,
        graceSeconds: 1,
        overdueSince: call === 'schedules.markOverdue' ? null : new Date(9),
        updatedAt: new Date(0),
      })
      .execute();
    await db.insertInto('repositoryMetrics').values({ id: repository, sizeBytes: 1 }).execute();
    await db
      .insertInto('repositoryMeter')
      .values({ repositoryId: repository, ...reading })
      .execute();
    await db
      .insertInto('supportLogSessions')
      .values({ ...owner, id: session, jobId: 'j', jobName: 'j', includesPaths: false })
      .execute();
    await db
      .insertInto('storageCredits')
      .values({
        ...{ ...owner, id: id('f'), source: 'staff', reference: 'r', megabyteMonths: 800_000, reason: 'r' },
        ...{ createdBy: 'staff', createdAt: new Date(0) },
      })
      .execute();
  };

  const waitingStatement = async () => {
    const { rows } = await sql`select query from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`.execute(database.db);
    return rows[0]?.query;
  };

  const runWhileLocked = async (repositories, work, table, lock) => {
    let settled = false;
    let running;
    let blocked;
    await database.db.transaction().execute(async (transaction) => {
      const key = { repositorySchedules: 'repositoryId', repositoryMeter: 'repositoryId' }[table] ?? 'id';
      await sql`select 1 from ${sql.table(table)} where ${sql.ref(key)} = ${ROWS[table]} ${sql.raw(lock)}`.execute(
        transaction,
      );
      running = work(repositories)
        .then((value) => ({ value: value instanceof Object ? 'object' : value }), describeError)
        .finally(() => (settled = true));
      while (!settled && !blocked) {
        // The server may show the wait before it shows the statement that waits.
        blocked = (await waitingStatement()) && (await waitingStatement());
      }
    });
    return { blocked, outcome: await running };
  };

  it.each(Object.entries(WORK))(
    'waits for the same rows as the original in %s',
    async (call, work) => {
      const waits = { original: [], bridged: [], native: [] };
      for (const table of Object.keys(ROWS)) {
        for (const lock of LOCKS) {
          for (const [name, repositories] of Object.entries(implementations)) {
            await reset(call);
            const { blocked, outcome } = await runWhileLocked(repositories, work, table, lock);
            waits[name].push([table, lock, blocked, outcome.error ?? typeof outcome.value]);
          }
        }
      }
      expect(waits.original.filter(([, , blocked]) => blocked).length).toBeGreaterThan(0);
      expect(waits.bridged).toEqual(waits.original);
      expect(waits.native).toEqual(waits.original);
    },
    60_000,
  );

  const mixed = (count) => Array.from({ length: count }, (_, index) => Object.values(implementations)[index % 3]);

  it('gives every concurrent outcome its own predecessor', async () => {
    const statuses = ['complete', 'warn', 'failed'];
    const previous = await Promise.all(
      mixed(30).map(({ history }, index) =>
        history.recordOutcome({
          repositoryId: repository,
          backupStatus: statuses[index % 3],
          createdAt: new Date(1000),
          id: `${id('f').slice(0, -2)}${String(index).padStart(2, '0')}`,
        }),
      ),
    );
    expect(previous.filter((status) => status === undefined)).toHaveLength(1);
  });

  it('counts every report of a support session once', async () => {
    const reports = Array.from({ length: 10 }, (_, index) => `${id('e').slice(0, -1)}${index}`);
    const outcomes = await Promise.all(
      mixed(60).map(({ supportLogs }, index) => supportLogs.addStats(session, reports[index % 10], stats)),
    );
    expect(outcomes.filter((outcome) => outcome === 'applied')).toHaveLength(10);
    expect(outcomes.filter((outcome) => outcome === 'duplicate')).toHaveLength(50);
    const row = await implementations.native.supportLogs.getById(session);
    expect(row).toMatchObject({ lineCount: '10', byteCount: '20', batchCount: '10', droppedLineCount: '0' });
  });

  it('never spends more credits than there are', async () => {
    const outcomes = await Promise.all(
      mixed(60).map(({ credits }, index) => settled(credits.record(meterOf(index % 10)))),
    );
    expect(outcomes).toEqual(outcomes.map(() => 'done'));
    const { rows } = await sql`select (select count(*)::int from "storageCreditDays") as days,
      sum("megabyteMonths")::int as spent from "storageCreditDebits"`.execute(database.db);
    expect(rows).toEqual([{ days: 10, spent: 800_000 }]);
  });

  it.each(['original', 'bridged', 'native'])('undoes everything when the audit callback of %s throws', async (name) => {
    const failure = new RangeError('stop');
    const { connections } = implementations[name];
    const failing = connections.deleteWithRepositories(connection, () => {
      throw failure;
    });
    await expect(failing).rejects.toBe(failure);
    const invalid = connections.deleteWithRepositories(connection, () => [audit, { ...audit, action: 'nope' }]);
    await expect(invalid).rejects.toMatchObject({ code: '22P02' });
    expect(await connections.hasWriteOnceRepositories(connection)).toBe(true);
    const { rows } = await sql`select 1 from "auditLog"`.execute(database.db);
    expect(rows).toEqual([]);
    await connections.touchLastSeen(connection);
  });
});
