import { Kysely, sql } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DB } from 'src/schema/index.js';
import { getKyselyConfig } from 'src/utils/database.js';

export const createMigrationSchema = async () => {
  const schema = `migration_test_${new CryptoRepository().randomHex(8)}`;
  const adminDb = new Kysely<DB>(getKyselyConfig());
  await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(adminDb);

  const db = new Kysely<DB>(getKyselyConfig({ connection: { TimeZone: 'UTC', search_path: schema } }));
  const migrator = new Migrator({
    db,
    migrationTableSchema: schema,
    migrationLockTableName: 'kysely_migrations_lock',
    migrationTableName: 'kysely_migrations',
    provider: new FileMigrationProvider({
      fs: { readdir },
      path: { join },
      migrationFolder: join(import.meta.dirname, '..', '..', 'src/schema/migrations'),
    }),
  });

  const drop = async () => {
    await db.destroy();
    await sql`DROP SCHEMA ${sql.id(schema)} CASCADE`.execute(adminDb);
    await adminDb.destroy();
  };

  return { db, migrator, drop };
};
