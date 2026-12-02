import { Injectable } from '@nestjs/common';
import { Kysely, sql, Transaction } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { InjectKysely } from 'nestjs-kysely';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  LOCK_HEARTBEAT_MS,
  LOCK_KEEPALIVE_PROBES,
  MIGRATION_LOCK_TABLE,
  MIGRATION_TABLE,
  TABLE_PREFIX,
} from '../const.js';
import { DB } from '../schema/index.js';
import { LoggingRepository } from './logging.repository.js';
import { StorageRepository } from './storage.repository.js';

export type HoldLockOptions = {
  onLost?: () => void;
  isPaused?: () => boolean;
  heartbeatMs?: number;
};

@Injectable()
export class DatabaseRepository {
  constructor(
    @InjectKysely('orchestrator') private db: Kysely<DB>,
    private readonly storage: StorageRepository,
    private readonly logger: LoggingRepository,
  ) {
    this.logger.setContext(DatabaseRepository.name);
  }

  holdLock(
    key: string,
    { onLost, isPaused, heartbeatMs = LOCK_HEARTBEAT_MS }: HoldLockOptions = {},
  ): Promise<(() => Promise<void>) | undefined> {
    const acquired = Promise.withResolvers<(() => Promise<void>) | undefined>();
    const released = Promise.withResolvers<'released'>();
    const lost = Promise.withResolvers<void>();
    const keepTerminatedConnectionOutOfPool = () => new Promise<never>(() => {});

    const session = this.db.connection().execute(async (connection) => {
      const {
        rows: [{ locked, pid, started }],
      } = await sql<{
        locked: boolean;
        pid: number;
        started: string;
      }>`SELECT pg_try_advisory_lock(hashtext(${key})) AS locked, pg_backend_pid() AS pid, backend_start::text AS started
         FROM pg_stat_activity WHERE pid = pg_backend_pid()`.execute(connection);

      if (!locked) {
        acquired.resolve(undefined);
        return;
      }

      // a leader whose node vanishes never closes its socket, so the server has to probe it to free the lock
      const keepaliveSeconds = String(Math.max(1, Math.ceil(heartbeatMs / 1000)));
      await sql`SELECT set_config('tcp_keepalives_idle', ${keepaliveSeconds}, false),
                       set_config('tcp_keepalives_interval', ${keepaliveSeconds}, false),
                       set_config('tcp_keepalives_count', ${String(LOCK_KEEPALIVE_PROBES)}, false)`.execute(connection);

      acquired.resolve(() => {
        released.resolve('released');
        return settled;
      });

      while ((await Promise.race([released.promise, delay(heartbeatMs, 'beat', { ref: false })])) === 'beat') {
        if (isPaused?.()) {
          continue;
        }

        if ((await this.stillHolds(key, pid, started, heartbeatMs)) === false) {
          lost.resolve();
          onLost?.();
          return keepTerminatedConnectionOutOfPool();
        }
      }

      const { rows } = await sql`SELECT 1 FROM pg_stat_activity WHERE pid = ${pid}`.execute(this.db);
      if (rows.length === 0) {
        lost.resolve();
        return keepTerminatedConnectionOutOfPool();
      }

      await sql`SELECT pg_advisory_unlock(hashtext(${key}))`.execute(connection);
    });

    const settled = Promise.race([session, lost.promise]).catch((error: unknown) => {
      this.logger.warn('Advisory lock session failed', error);
      acquired.reject(error);
    });

    return acquired.promise;
  }

  // querying the held connection itself after the server dropped it crashes postgres.js, so ask through the pool;
  // an unreachable database proves nothing, and giving up a session that still holds the lock would strand it
  private async stillHolds(key: string, pid: number, started: string, timeoutMs: number) {
    const query = sql`
      SELECT 1 FROM pg_locks
      JOIN pg_stat_activity USING (pid)
      WHERE locktype = 'advisory'
        AND granted
        AND objid = hashtext(${key})::oid
        AND pid = ${pid}
        AND backend_start::text = ${started}`
      .execute(this.db)
      .then(
        ({ rows }) => rows.length > 0,
        () => null,
      );

    return Promise.race([query, delay(timeoutMs, null, { ref: false })]);
  }

  withSessionLock<R>(key: string, callback: () => Promise<R>): Promise<R> {
    return this.db.connection().execute(async (connection) => {
      await sql`SELECT pg_advisory_lock(hashtext(${key}))`.execute(connection);
      try {
        return await callback();
      } finally {
        await sql`SELECT pg_advisory_unlock(hashtext(${key}))`.execute(connection);
      }
    });
  }

  withLock<R>(key: string, callback: (trx: Transaction<DB>) => Promise<R>): Promise<R> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`.execute(trx);
      return callback(trx);
    });
  }

  async runMigrations(): Promise<void> {
    const {
      rows: [{ value }],
    } = await sql<{ value: unknown }>`SELECT 1::int8 AS value`.execute(this.db);
    if (typeof value !== 'number') {
      throw new TypeError('Misconfigured dialect: enable convertBigIntToNumber');
    }

    const { error, results } = await this.createMigrator().migrateToLatest();

    for (const result of results ?? []) {
      if (result.status === 'Success') {
        this.logger.debug(`Migration "${result.migrationName}" succeeded`);
      }

      if (result.status === 'Error') {
        this.logger.error(`Migration "${result.migrationName}" failed`);
      }
    }

    if (error) {
      this.logger.error(`Migrations failed: ${error}`);
      throw new Error('Migrations failed.');
    }

    this.logger.log('Finished running migrations');
  }

  async truncateTables(): Promise<void> {
    const { rows } = await sql<{ tablename: string }>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = current_schema()
        AND starts_with(tablename, ${TABLE_PREFIX})
        AND tablename NOT IN (${MIGRATION_TABLE}, ${MIGRATION_LOCK_TABLE})`.execute(this.db);

    if (rows.length === 0) {
      return;
    }

    const tables = sql.join(rows.map(({ tablename }) => sql.table(tablename)));
    await sql`TRUNCATE ${tables}`.execute(this.db);
  }

  private createMigrator(): Migrator {
    return new Migrator({
      db: this.db,
      migrationLockTableName: MIGRATION_LOCK_TABLE,
      migrationTableName: MIGRATION_TABLE,
      provider: new FileMigrationProvider({
        fs: {
          readdir: this.storage.readdir,
        },
        path: { join },
        migrationFolder: join(import.meta.dirname, '..', 'schema/migrations'),
      }),
    });
  }
}
