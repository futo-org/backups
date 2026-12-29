import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { seed } from './seed.mjs';
import { Migrator, connection, loadMigrations, openDatabase, placement, postgres, sets } from './toolchain.mjs';

const run = promisify(execFile);
const [migrate, ...only] = process.argv.slice(2);
if (!migrate) {
  throw new Error('usage: node differential.mjs <path of the migrate example> [yucca-api|orchestrator|environment]');
}
const pgDump = (process.env.PG_DUMP ?? 'pg_dump').split(' ');
const started = new Date();
const admin = postgres(connection('postgres'));
const tally = { comparisons: 0, seededRows: 0, failures: 0, migrated: 0, bothRejected: 0 };

const create = async (name, template = 'template0') => {
  await admin.unsafe(`drop database if exists "${name}" with (force)`);
  await admin.unsafe(`create database "${name}" template "${template}"`);
};

const environment = (values) => ({
  ...process.env,
  LEGACY_SITE_CODE: undefined,
  LEGACY_STORAGE_CLUSTER_CODE: undefined,
  ...values,
});

const withRust = async (set, database, target, values = placement) => {
  try {
    await run(migrate, [set, database, target], { env: environment(values) });
    return null;
  } catch (error) {
    if (error.code !== 1) throw error;
    return error.stdout.trimEnd();
  }
};

const withTypeScript = async (set, database, target, values = placement) => {
  for (const name of Object.keys(placement)) {
    if (values[name] === undefined) delete process.env[name];
    else process.env[name] = values[name];
  }
  const migrations = await loadMigrations(set);
  const db = openDatabase(database);
  const migrator = new Migrator({
    db,
    provider: { getMigrations: async () => migrations },
    migrationTableName: sets[set].table,
    migrationLockTableName: sets[set].lockTable,
  });
  const { error } = target === 'latest' ? await migrator.migrateToLatest() : await migrator.migrateTo(target);
  await db.destroy();
  return error ? String(error) : null;
};

const dump = async (database, ...flags) => {
  const [command, ...prefix] = pgDump;
  const { stdout } = await run(command, [...prefix, ...flags, database], { maxBuffer: 1 << 28 });
  return stdout.split('\n').filter((line) => !/^\\(un)?restrict /.test(line));
};

const schema = async (database) => (await dump(database, '--schema-only', '--no-owner')).join('\n');

const data = async (database, set) => {
  const lines = await dump(database, '--data-only', '--inserts', `--exclude-table=${sets[set].table}`);
  return lines.filter((line) => line.startsWith('INSERT') || line.startsWith('SELECT pg_catalog.setval'));
};

const settle = (lines, known) =>
  lines
    .map((line) =>
      line
        .replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?\+00/g, (at) => (new Date(at) >= started ? '<now>' : at))
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) =>
          known.has(id) ? id : '<new>',
        ),
    )
    .sort()
    .join('\n');

const bookkeeping = async (database, set) => {
  const sql = postgres(connection(database));
  const rows = await sql.unsafe(`select name, timestamp from "${sets[set].table}" order by timestamp, name`);
  const lock = await sql.unsafe(`select * from "${sets[set].lockTable}"`);
  await sql.end();
  const malformed = rows.filter(({ timestamp }) => new Date(timestamp).toISOString() !== timestamp);
  return JSON.stringify({ names: rows.map(({ name }) => name), malformed, lock });
};

const check = (label, expected, actual) => {
  tally.comparisons++;
  if (expected !== actual) {
    tally.failures++;
    const left = (expected ?? 'null').split('\n');
    const right = (actual ?? 'null').split('\n');
    const index = left.findIndex((line, position) => line !== right[position]);
    console.error(`DIFFERENT ${label}\n  ts:   ${left[index]}\n  rust: ${right[index]}`);
  }
};

const compare = async (label, set, left, right, known) => {
  check(`${label} schema`, await schema(left), await schema(right));
  check(`${label} data`, settle(await data(left, set), known), settle(await data(right, set), known));
  check(`${label} bookkeeping`, await bookkeeping(left, set), await bookkeeping(right, set));
};

const seeded = async (database, number, attempts = 24) => {
  const sql = postgres(connection(database));
  const inserted = await seed(sql, number, attempts);
  await sql.end();
  return inserted;
};

const identifiers = async (database, set) =>
  new Set((await data(database, set)).join('\n').match(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g));

const continueFrom = async (set, name, number, attempts) => {
  await create('ts_start', 'ts_base');
  await create('rust_start', 'rust_base');
  const rows = await seeded('ts_start', number, attempts);
  if (rows !== (await seeded('rust_start', number, attempts))) throw new Error('the databases were seeded differently');
  tally.seededRows += rows;
  const known = await identifiers('ts_start', set);

  await create('ts_ts', 'ts_start');
  await create('ts_rust', 'ts_start');
  await create('rust_ts', 'rust_start');
  const expected = await withTypeScript(set, 'ts_ts', 'latest');
  const label = `${name} with ${rows} rows`;
  check(`${label} then Rust outcome`, expected, await withRust(set, 'ts_rust', 'latest'));
  check(`${label} by Rust then TypeScript outcome`, expected, await withTypeScript(set, 'rust_ts', 'latest'));
  await compare(`${label} then Rust`, set, 'ts_ts', 'ts_rust', known);
  await compare(`${label} by Rust then TypeScript`, set, 'ts_ts', 'rust_ts', known);
  console.log(`${set} ${label}: ${expected ?? 'migrated'}`);
  tally[expected === null ? 'migrated' : 'bothRejected']++;
  return expected === null;
};

const everyStart = async (set) => {
  const names = Object.keys(await loadMigrations(set));
  await create('ts_base');
  await create('rust_base');
  for (const [index, name] of names.entries()) {
    check(`${name} outcome`, await withTypeScript(set, 'ts_base', name), await withRust(set, 'rust_base', name));
    await compare(`${name} empty`, set, 'ts_base', 'rust_base', new Set());

    for (const attempts of [24, 8, 3, 1]) {
      if (await continueFrom(set, name, index + 1, attempts)) break;
    }
  }
};

const everyDescent = async (set) => {
  const names = Object.keys(await loadMigrations(set));
  await create('ts_down');
  await withTypeScript(set, 'ts_down', 'latest');
  await seeded('ts_down', 1);
  await create('rust_down', 'ts_down');
  const known = await identifiers('ts_down', set);
  for (const name of names.toReversed().slice(1)) {
    const expected = await withTypeScript(set, 'ts_down', name);
    check(`down to ${name} outcome`, expected, await withRust(set, 'rust_down', name));
    if (expected !== null) {
      console.log(`${set} down to ${name}: rejected by both: ${expected}`);
      for (const database of ['ts_down', 'rust_down']) {
        const sql = postgres(connection(database));
        const tables =
          await sql`select tablename from pg_tables where schemaname = 'public' and tablename !~ 'kysely|overrides'`;
        await sql.unsafe(`truncate ${tables.map(({ tablename }) => `"${tablename}"`).join(', ')}`);
        await sql.end();
      }
      check(
        `emptied down to ${name} outcome`,
        await withTypeScript(set, 'ts_down', name),
        await withRust(set, 'rust_down', name),
      );
    }
    await compare(`down to ${name}`, set, 'ts_down', 'rust_down', known);
  }
};

const environments = [
  {},
  { LEGACY_SITE_CODE: 'fsn1' },
  { LEGACY_STORAGE_CLUSTER_CODE: 'fsn1-ceph-1' },
  ...[
    ['', 'fsn1-ceph'],
    ['fsn1', ''],
    ['fsn1', 'fsn1-ceph-1'],
    ['a', 'a-'],
    ['0-', '0--'],
    ['us-east', 'us-east-1-ceph'],
    ['fsn1', 'fsn1'],
    ['fsn1', 'fsn10-ceph'],
    ['fsn1', 'hel1-ceph'],
    ['FSN1', 'FSN1-ceph'],
    ['-fsn1', '-fsn1-ceph'],
    ['fsn_1', 'fsn_1-ceph'],
    ['fsn1\n', 'fsn1\n-ceph'],
    ["fsn'1", "fsn'1-ceph"],
    ['fsné', 'fsné-ceph'],
    ['a'.repeat(62), `${'a'.repeat(62)}-1`],
    ['a'.repeat(62), `${'a'.repeat(62)}-12`],
    ['a'.repeat(65), `${'a'.repeat(65)}-1`],
  ].map(([site, cluster]) => ({ LEGACY_SITE_CODE: site, LEGACY_STORAGE_CLUSTER_CODE: cluster })),
];

const everyEnvironment = async () => {
  const set = 'yucca-api';
  const names = Object.keys(await loadMigrations(set));
  const coded = names.findIndex((name) => name.endsWith('AddSettingsAndSiteColumns'));
  await create('ts_before');
  await withTypeScript(set, 'ts_before', names[coded - 1]);
  await seeded('ts_before', 7);
  const known = await identifiers('ts_before', set);
  for (const values of environments) {
    await create('ts_environment', 'ts_before');
    await create('rust_environment', 'ts_before');
    const label = `environment ${JSON.stringify(values)}`;
    const expected = await withTypeScript(set, 'ts_environment', 'latest', values);
    check(`${label} outcome`, expected, await withRust(set, 'rust_environment', 'latest', values));
    await compare(label, set, 'ts_environment', 'rust_environment', known);
    console.log(`${label}: ${expected ?? 'migrated'}`);
  }
};

for (const set of Object.keys(sets)) {
  if (only.length === 0 || only.includes(set)) {
    await everyStart(set);
    await everyDescent(set);
  }
}
if (only.length === 0 || only.includes('environment')) {
  await everyEnvironment();
}

for (const name of ['base', 'start', 'down', 'environment'].flatMap((stage) => [`ts_${stage}`, `rust_${stage}`])) {
  await admin.unsafe(`drop database if exists "${name}" with (force)`);
}
for (const name of ['ts_ts', 'ts_rust', 'rust_ts', 'ts_before']) {
  await admin.unsafe(`drop database if exists "${name}" with (force)`);
}
await admin.end();
console.log(JSON.stringify(tally));
process.exitCode = tally.failures === 0 ? 0 : 1;
