import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { InjectKysely } from 'nestjs-kysely';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseLock } from 'src/enum.js';
import { env } from 'src/env.js';
import { DB } from 'src/schema/index.js';
import { getKyselyConfig } from 'src/utils/database.js';

@Injectable()
export class DatabaseRepository {
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private logger: LoggerRepository,
  ) {}

  private readonly locks = new Kysely<DB>(getKyselyConfig());

  async shutdown() {
    await this.db.destroy();
    await this.locks.destroy();
  }

  withLock<R>(lock: DatabaseLock, callback: () => Promise<R>): Promise<R>;
  withLock<R>(lock: DatabaseLock, key: string, callback: () => Promise<R>): Promise<R>;
  async withLock<R>(lock: DatabaseLock, ...args: [() => Promise<R>] | [string, () => Promise<R>]): Promise<R> {
    const [key, callback] = args.length === 1 ? [undefined, args[0]] : args;
    let result;

    await this.locks.connection().execute(async (connection) => {
      try {
        await this.acquireLock(lock, connection, key);
        result = await callback();
      } finally {
        await this.releaseLock(lock, connection, key);
      }
    });

    return result as R;
  }

  async tryWithLock(lock: DatabaseLock, callback: () => Promise<void>): Promise<void> {
    await this.locks.connection().execute(async (connection) => {
      const { rows } = await sql<{ acquired: boolean }>`SELECT pg_try_advisory_lock(${lock}) AS acquired`.execute(
        connection,
      );

      if (!rows[0].acquired) {
        return;
      }

      try {
        await callback();
      } finally {
        await this.releaseLock(lock, connection);
      }
    });
  }

  private async acquireLock(lock: DatabaseLock, connection: Kysely<DB>, key?: string): Promise<void> {
    const statement =
      key === undefined
        ? sql`SELECT pg_advisory_lock(${lock})`
        : sql`SELECT pg_advisory_lock(${lock}, hashtext(${key}))`;
    await statement.execute(connection);
  }

  private async releaseLock(lock: DatabaseLock, connection: Kysely<DB>, key?: string): Promise<void> {
    const statement =
      key === undefined
        ? sql`SELECT pg_advisory_unlock(${lock})`
        : sql`SELECT pg_advisory_unlock(${lock}, hashtext(${key}))`;
    await statement.execute(connection);
  }

  async runMigrations(): Promise<void> {
    this.logger.debug('Running migrations');

    const migrator = this.createMigrator();
    const { error, results } = await migrator.migrateToLatest();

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

      if (env.NODE_ENV === 'development') {
        this.logger.warn(`⚠️ Ignoring error in development mode!`);
      } else {
        throw error;
      }
    }

    this.logger.info('Finished running migrations');
  }

  private createMigrator(): Migrator {
    return new Migrator({
      db: this.db,
      migrationLockTableName: 'kysely_migrations_lock',
      allowUnorderedMigrations: env.NODE_ENV === 'development',
      migrationTableName: 'kysely_migrations',
      provider: new FileMigrationProvider({
        fs: {
          readdir,
        },
        path: { join },
        migrationFolder: join(import.meta.dirname, '..', 'schema/migrations'),
        import: (path) => import(pathToFileURL(path).href),
      }),
    });
  }
}
