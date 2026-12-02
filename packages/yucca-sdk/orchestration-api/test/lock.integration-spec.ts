import { createPostgres } from '@immich/sql-tools';
import { jest } from '@jest/globals';
import { Kysely, sql } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseRepository } from '../src/repositories/database.repository.js';
import { LoggingRepository } from '../src/repositories/logging.repository.js';
import { StorageRepository } from '../src/repositories/storage.repository.js';
import type { DB } from '../src/schema/index.js';

const connectTo = (database: string, onClose?: () => void) => {
  const dialect = new PostgresJSDialect({
    postgres: createPostgres({
      onClose,
      connection: {
        connectionType: 'parts',
        host: process.env.POSTGRES_HOST ?? 'localhost',
        port: Number(process.env.POSTGRES_PORT ?? 15_432),
        username: process.env.POSTGRES_USERNAME ?? 'postgres',
        password: process.env.POSTGRES_PASSWORD ?? 'postgres',
        database,
      },
    }),
  });

  return new Kysely<DB>({ dialect });
};

const LEADER_LOCK = 'futo_backups_module_config';

const workers: Array<Kysely<DB>> = [];
const releases: Array<() => Promise<void>> = [];
const databaseName = process.env.POSTGRES_DATABASE ?? 'yucca';

const startWorker = (name = databaseName, onClose?: () => void) => {
  const db = connectTo(name, onClose);
  const database = new DatabaseRepository(db, new StorageRepository(), LoggingRepository.create());
  workers.push(db);

  return {
    db,
    database,
    async holdLock(onLost?: () => void, heartbeatMs?: number) {
      const release = await database.holdLock(LEADER_LOCK, { onLost, heartbeatMs });
      if (release) {
        releases.push(release);
      }

      return release;
    },
  };
};

const terminateLockHolder = async (db: Kysely<DB>) => {
  const { rows } = await sql<{ terminated: boolean }>`
    SELECT pg_terminate_backend(pid) AS terminated
    FROM pg_locks
    WHERE locktype = 'advisory'
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND objid = hashtext(${LEADER_LOCK})::oid
  `.execute(db);

  expect(rows).toEqual([{ terminated: true }]);
};

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(workers.splice(0).map((db) => db.destroy()));
});

describe('holdLock', () => {
  it('lets only one worker hold the lock', async () => {
    await expect(startWorker().holdLock()).resolves.toBeInstanceOf(Function);
    await expect(startWorker().holdLock()).resolves.toBeUndefined();
  });

  it('keeps the lock when the pool resets its connections', async () => {
    const first = startWorker();
    await first.holdLock();

    await sql`SELECT pg_advisory_unlock_all()`.execute(first.db);

    await expect(startWorker().holdLock()).resolves.toBeUndefined();
  });

  it('frees the lock for another worker once released', async () => {
    const release = await startWorker().holdLock();

    await release!();

    await expect(startWorker().holdLock()).resolves.toBeInstanceOf(Function);
  });

  it('releases cleanly after the database terminates the lock connection', async () => {
    const closed = Promise.withResolvers<void>();
    const release = await startWorker(databaseName, closed.resolve).holdLock();
    const other = startWorker();

    await terminateLockHolder(other.db);
    await closed.promise;

    await expect(release!()).resolves.toBeUndefined();
    await expect(other.holdLock()).resolves.toBeInstanceOf(Function);
  });

  it('keeps the terminated lock connection out of the pool after release', async () => {
    const closed = Promise.withResolvers<void>();
    const worker = startWorker(databaseName, closed.resolve);
    const release = await worker.holdLock();

    await terminateLockHolder(worker.db);
    await closed.promise;
    await release!();

    for (let query = 0; query < 3; query++) {
      await expect(sql`SELECT 1`.execute(worker.db)).resolves.toBeDefined();
    }
  });

  it('reports the lock lost once its connection is terminated', async () => {
    const lost = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const worker = startWorker(databaseName, closed.resolve);
    await worker.holdLock(lost.resolve, 50);

    await terminateLockHolder(startWorker().db);

    await expect(lost.promise).resolves.toBeUndefined();
    await closed.promise;
    await expect(startWorker().holdLock()).resolves.toBeInstanceOf(Function);
  });

  it('keeps the lock while its connection stays idle between heartbeats', async () => {
    const onLost = jest.fn();
    await startWorker().holdLock(onLost, 50);

    await delay(500);

    expect(onLost).not.toHaveBeenCalled();
    await expect(startWorker().holdLock()).resolves.toBeUndefined();
  });

  it('serializes callers of a session lock across workers', async () => {
    const order: string[] = [];
    const first = Promise.withResolvers<void>();
    const run = (name: string, wait?: Promise<void>) =>
      startWorker().database.withSessionLock('futo_backups_test_session', async () => {
        order.push(`${name}:start`);
        await wait;
        order.push(`${name}:end`);
      });

    const running = run('first', first.promise);
    await delay(100);
    const queued = run('second');
    await delay(100);
    first.resolve();
    await Promise.all([running, queued]);

    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });

  it('rejects when the database cannot be reached', async () => {
    await expect(startWorker('missing_database').holdLock()).rejects.toThrow(/does not exist/);
  });
});
