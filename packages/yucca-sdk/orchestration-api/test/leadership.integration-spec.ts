import { createPostgres } from '@immich/sql-tools';
import { jest } from '@jest/globals';
import { Kysely, sql } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { setTimeout as delay } from 'node:timers/promises';
import { LEADER_ELECTION_INTERVAL_MS, LEADER_LOCK, LOCK_HEARTBEAT_MS } from '../src/const.js';
import { DatabaseRepository } from '../src/repositories/database.repository.js';
import { LoggingRepository } from '../src/repositories/logging.repository.js';
import { ModuleConfigRepository } from '../src/repositories/moduleConfig.repository.js';
import { StorageRepository } from '../src/repositories/storage.repository.js';
import type { DB } from '../src/schema/index.js';
import { BootstrapService } from '../src/services/bootstrap.service.js';
import { waitFor } from './testUtils.js';

const connect = () =>
  new Kysely<DB>({
    dialect: new PostgresJSDialect({
      postgres: createPostgres({
        connection: {
          connectionType: 'parts',
          host: process.env.POSTGRES_HOST ?? 'localhost',
          port: Number(process.env.POSTGRES_PORT ?? 15_432),
          username: process.env.POSTGRES_USERNAME ?? 'postgres',
          password: process.env.POSTGRES_PASSWORD ?? 'postgres',
          database: process.env.POSTGRES_DATABASE ?? 'yucca',
        },
      }),
    }),
  });

const done = () => Promise.resolve();

const connections: Array<Kysely<DB>> = [];
const shutdowns: Array<() => Promise<void>> = [];

const startInstance = async ({ clustered = false } = {}) => {
  const db = connect();
  connections.push(db);

  const database = new DatabaseRepository(db, new StorageRepository(), LoggingRepository.create());
  jest.spyOn(database, 'runMigrations').mockResolvedValue();
  const moduleConfig = new ModuleConfigRepository(
    { statePath: '/nonexistent', requireLock: true, onInternalEvent: clustered ? () => {} : undefined } as never,
    { emit: () => true } as never,
  );
  const jobService = {
    bootstrap: jest.fn(() => Promise.resolve()),
    takeOver: jest.fn(() => Promise.resolve()),
    stepDown: jest.fn(() => Promise.resolve()),
  };
  const failures: unknown[] = [];

  const service = new BootstrapService(
    LoggingRepository.create(),
    database,
    { importFrom: done } as never,
    jobService as never,
    {
      bootstrap: done,
      getStateSummary: () => Promise.resolve({ backends: 0, repositories: 0, activeSchedules: 0 }),
    } as never,
    { bootstrap: done } as never,
    { bootstrap: done, resumeInterruptedBackups: done, reportSchedules: done } as never,
    { markReady: () => {}, markFailed: (error: unknown) => failures.push(error) } as never,
    moduleConfig,
    { bootstrap: done } as never,
    { isAvailable: () => Promise.resolve(true) } as never,
    { bootstrap: done } as never,
    { bootstrap: done } as never,
  );

  await service.onApplicationBootstrap();
  expect(failures).toEqual([]);

  shutdowns.push(async () => {
    service.beforeApplicationShutdown();
    await moduleConfig.beforeApplicationShutdown();
  });

  return { service, moduleConfig, jobService };
};

const terminateLockHolder = async () => {
  const db = connect();
  connections.push(db);

  const { rows } = await sql<{ terminated: boolean }>`
    SELECT pg_terminate_backend(pid) AS terminated
    FROM pg_locks
    WHERE locktype = 'advisory'
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND objid = hashtext(${LEADER_LOCK})::oid
  `.execute(db);

  expect(rows).toEqual([{ terminated: true }]);
};

const lockHolders = async () => {
  const db = connect();
  connections.push(db);

  const { rows } = await sql`
    SELECT 1 FROM pg_locks
    WHERE locktype = 'advisory' AND granted AND objid = hashtext(${LEADER_LOCK})::oid
  `.execute(db);

  return rows.length;
};

afterEach(async () => {
  await Promise.all(shutdowns.splice(0).map((shutdown) => shutdown()));
  await Promise.all(connections.splice(0).map((db) => db.destroy()));
});

describe('leadership', () => {
  it('stops its jobs, then takes leadership back and reconciles once its lock connection drops', async () => {
    const leader = await startInstance();
    expect(leader.moduleConfig.hasLock()).toBe(true);
    expect(leader.jobService.bootstrap).toHaveBeenCalledTimes(1);

    await terminateLockHolder();

    await waitFor(() => leader.jobService.takeOver.mock.calls.length === 1, 3 * LEADER_ELECTION_INTERVAL_MS);
    expect(leader.jobService.stepDown).toHaveBeenCalledTimes(1);
    expect(leader.moduleConfig.hasLock()).toBe(true);
    await expect(lockHolders()).resolves.toBe(1);
  }, 30_000);

  it('reconciles like a takeover when it starts as the leader of a cluster', async () => {
    const standalone = await startInstance();
    expect(standalone.jobService.bootstrap).toHaveBeenCalledTimes(1);
    expect(standalone.jobService.takeOver).not.toHaveBeenCalled();
    await shutdowns.pop()?.();

    const clustered = await startInstance({ clustered: true });
    expect(clustered.moduleConfig.hasLock()).toBe(true);
    expect(clustered.jobService.takeOver).toHaveBeenCalledTimes(1);
    expect(clustered.jobService.bootstrap).not.toHaveBeenCalled();
  }, 30_000);

  it('keeps leadership through a restore that drops its lock connection, without reconciling jobs', async () => {
    const leader = await startInstance();

    await leader.service.withLeadershipPaused(async () => {
      await terminateLockHolder();
      await delay(LOCK_HEARTBEAT_MS + LEADER_ELECTION_INTERVAL_MS);
      expect(leader.moduleConfig.hasLock()).toBe(true);
    });

    expect(leader.moduleConfig.hasLock()).toBe(true);
    await expect(lockHolders()).resolves.toBe(1);

    await delay(LEADER_ELECTION_INTERVAL_MS + 1000);
    expect(leader.jobService.stepDown).not.toHaveBeenCalled();
    expect(leader.jobService.takeOver).not.toHaveBeenCalled();
  }, 30_000);

  it('leaves leadership to the instance that took it during the restore', async () => {
    const leader = await startInstance();
    const follower = await startInstance();
    expect(follower.moduleConfig.hasLock()).toBe(false);

    await leader.service.withLeadershipPaused(async () => {
      await terminateLockHolder();
      await waitFor(() => follower.moduleConfig.hasLock(), 3 * LEADER_ELECTION_INTERVAL_MS);
    });

    expect(leader.moduleConfig.hasLock()).toBe(false);
    await expect(lockHolders()).resolves.toBe(1);
  }, 30_000);
});
