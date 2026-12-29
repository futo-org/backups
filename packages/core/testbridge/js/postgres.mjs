import { Kysely, sql } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { getKyselyConfig } from 'src/utils/database.js';

const oracleRoot = path.join(process.env.ORACLE_ROOT ?? path.resolve(import.meta.dirname, '../../../..'), 'packages');
const migrationFolder = path.join(oracleRoot, 'yucca-api/src/schema/migrations');

const quietly = (database) => new Kysely({ ...getKyselyConfig({ database, onnotice: () => {} }), log: () => {} });

export const migrate = async (db) => {
  const { error } = await new Migrator({
    db,
    migrationTableName: 'kysely_migrations',
    migrationLockTableName: 'kysely_migrations_lock',
    provider: new FileMigrationProvider({ fs: { readdir }, path, migrationFolder }),
  }).migrateToLatest();
  if (error) {
    throw error;
  }
};

export const openDatabase = async ({ migrated = true } = {}) => {
  const name = `parity_${randomBytes(8).toString('hex')}`;
  const admin = quietly();
  await sql`create database ${sql.id(name)}`.execute(admin);
  const db = quietly(name);
  if (migrated) {
    await migrate(db);
  }
  const drop = async () => {
    await db.destroy();
    await sql`drop database ${sql.id(name)} with (force)`.execute(admin);
    await admin.destroy();
  };
  return { db, name, drop };
};

/**
 * Two databases given the same work then hold the same rows: random and current defaults become a sequence, and
 * autovacuum, which moves rows and changes plans at its own time, no longer decides the order of an unordered scan. Work
 * that inserts rows at the same time needs ids that stay random, or an id could mean different rows.
 */
export const makeRepeatable = async (db, { hasRandomIds = false } = {}) => {
  await sql`create sequence parity`.execute(db);
  await sql`create function parity_uuid() returns uuid language sql as $$ select md5(nextval('parity')::text)::uuid $$`.execute(
    db,
  );
  await sql`create function parity_time() returns timestamptz language sql
    as $$ select '2026-01-01'::timestamptz + (nextval('parity') / 4) * interval '1 millisecond' $$`.execute(db);
  const { rows: tables } = await sql`select tablename as name from pg_tables where schemaname = 'public'`.execute(db);
  for (const { name } of tables) {
    await sql`alter table ${sql.table(name)} set (autovacuum_enabled = false)`.execute(db);
  }
  const { rows } = await sql`select table_name, column_name, column_default from information_schema.columns
    where table_schema = 'public' and column_default is not null and not table_name like 'kysely%'`.execute(db);
  for (const { table_name: table, column_name: column, column_default: value } of rows) {
    const replacement = /uuid\w*\(\)/i.test(value)
      ? hasRandomIds
        ? undefined
        : 'parity_uuid()'
      : /now\(\)|current_timestamp|clock_timestamp/i.test(value)
        ? 'parity_time()'
        : undefined;
    if (replacement) {
      await sql`alter table ${sql.table(table)} alter column ${sql.ref(column)} set default ${sql.raw(replacement)}`.execute(
        db,
      );
    }
  }
};

export const dumpTables = async (db, tables) => {
  const dump = {};
  for (const table of tables) {
    const { rows } = await sql`select to_jsonb(t) as row from ${sql.table(table)} t order by to_jsonb(t)::text`.execute(
      db,
    );
    dump[table] = rows.map(({ row }) => row);
  }
  return dump;
};
