import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const packages = join(import.meta.dirname, '..', '..', '..', '..');
export const crate = join(import.meta.dirname, '..', '..');
export const fixtures = join(crate, 'tests', 'fixtures');

const require = createRequire(join(packages, 'yucca-api', 'package.json'));
const load = (specifier) => import(pathToFileURL(require.resolve(specifier)).href);

export const kysely = await load('kysely');
export const { Migrator } = await load('kysely/migration');
export const { PostgresJSDialect } = await load('kysely-postgres-js');
export const { default: postgres } = await load('postgres');

export const sets = {
  'yucca-api': {
    folder: join(packages, 'yucca-api', 'src', 'schema', 'migrations'),
    table: 'kysely_migrations',
    lockTable: 'kysely_migrations_lock',
  },
  orchestrator: {
    folder: join(packages, 'yucca-sdk', 'orchestration-api', 'src', 'schema', 'migrations'),
    table: 'futo_backups_kysely_migrations',
    lockTable: 'futo_backups_kysely_migrations_lock',
  },
};

export const placement = { LEGACY_SITE_CODE: 'fsn1', LEGACY_STORAGE_CLUSTER_CODE: 'fsn1-ceph-1' };

export const loadMigrations = async (set) => {
  const files = (await readdir(sets[set].folder)).filter((file) => file.endsWith('.ts')).sort();
  const entries = await Promise.all(
    files.map(async (file) => [file.slice(0, -3), await import(pathToFileURL(join(sets[set].folder, file)).href)]),
  );
  return Object.fromEntries(entries);
};

export const recordingDatabase = (statements) =>
  new kysely.Kysely({
    dialect: {
      createAdapter: () => new kysely.PostgresAdapter(),
      createDriver: () => new kysely.DummyDriver(),
      createIntrospector: (db) => new kysely.PostgresIntrospector(db),
      createQueryCompiler: () => new kysely.PostgresQueryCompiler(),
    },
    log: ({ query }) => statements.push({ sql: query.sql, params: [...query.parameters] }),
  });

export const recordStep = async (migration, direction) => {
  const statements = [];
  await migration[direction](recordingDatabase(statements));
  return statements;
};

export const connection = (database = process.env.POSTGRES_DATABASE ?? 'postgres', options = {}) => ({
  host: process.env.POSTGRES_HOST ?? 'localhost',
  port: Number(process.env.POSTGRES_PORT ?? 25433),
  username: process.env.POSTGRES_USERNAME ?? 'postgres',
  password: process.env.POSTGRES_PASSWORD ?? 'postgres',
  database,
  onnotice: () => {},
  ...options,
  connection: { TimeZone: 'UTC', ...options.connection },
});

export const openDatabase = (database, log, options) =>
  new kysely.Kysely({ dialect: new PostgresJSDialect({ postgres: postgres(connection(database, options)) }), log });

const param = {
  null: () => null,
  text: (value) => value,
  number: (value) => Number(value),
  bool: (value) => value,
  date: (value) => new Date(value),
  json: (value) => value,
  array: (value) => value,
};

export const materialize = (params) => params.map(([kind, value]) => param[kind](value));

export const tag = (value) => {
  if (value === null) return ['null'];
  if (value instanceof Date) return ['date', Number.isNaN(value.getTime()) ? null : value.getTime()];
  if (Array.isArray(value)) return ['array', value.map(tag)];
  if (typeof value === 'number') return ['number', Object.is(value, -0) ? '-0' : String(value)];
  if (typeof value === 'object') return ['object', Object.entries(value).map(([key, entry]) => [key, tag(entry)])];
  return [typeof value, value];
};

export const describeError = (error) => {
  const { name, message, code, line, query, parameters, args, types, ...fields } = error;
  return { class: name, text: String(error), message, code, fields, order: Object.keys(error) };
};

export const lines = (vectors) => vectors.map((vector) => `${JSON.stringify(vector)}\n`).join('');
