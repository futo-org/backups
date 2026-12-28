import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Migrator,
  connection,
  fixtures,
  kysely,
  lines,
  loadMigrations,
  openDatabase,
  placement,
  postgres,
  recordStep,
  sets,
} from './toolchain.mjs';

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

const statementDigests = async () => {
  const vectors = [];
  for (const set of Object.keys(sets)) {
    Object.assign(process.env, placement);
    for (const [name, migration] of Object.entries(await loadMigrations(set))) {
      const step = async (direction) => (await recordStep(migration, direction)).map(({ sql }) => digest(sql));
      vectors.push([set, name, await step('up'), await step('down')]);
    }
  }
  return vectors;
};

const placementVectors = async () => {
  const migration = (await loadMigrations('yucca-api'))['20260729120000-AddSettingsAndSiteColumns'];
  const long = 'a'.repeat(62);
  const pairs = [
    [undefined, undefined],
    ['fsn1', undefined],
    [undefined, 'fsn1-ceph-1'],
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
    [long, `${long}-1`],
    [long, `${long}-12`],
    [`${long}aaa`, `${long}aaa-1`],
  ];
  const vectors = [];
  for (const [site, cluster] of pairs) {
    for (const [name, value] of [
      ['LEGACY_SITE_CODE', site],
      ['LEGACY_STORAGE_CLUSTER_CODE', cluster],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    const outcome = await recordStep(migration, 'up').then(
      (statements) => ({ statements: statements.map(({ sql, params }) => [sql, params]) }),
      (error) => ({ error: String(error) }),
    );
    vectors.push([site ?? null, cluster ?? null, outcome]);
  }
  Object.assign(process.env, placement);
  return vectors;
};

const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const INTROSPECTION = /^select "a"\."attname" as "column"/;

const scenarios = (names, table) => {
  const steps = {
    initial: ['to', names[1]],
    unchanged: ['to', names[1]],
    up: ['up'],
    down: ['down'],
    unknown: ['to', 'nowhere'],
    latest: ['latest'],
    'latest again': ['latest'],
    'a name the binary lacks': ['latest', `insert into "${table}" values ('zzz-Unknown', '2999-01-01T00:00:00.000Z')`],
    'the name removed again': ['latest', `delete from "${table}" where name = 'zzz-Unknown'`],
    'equal timestamps': ['latest', `update "${table}" set timestamp = '2026-01-01T00:00:00.000Z'`],
    'timestamps out of name order': [
      'latest',
      `update "${table}" set timestamp = '2025-01-01T00:00:00.000Z' where name = '${names[4]}'`,
    ],
    'a gap in the middle': [
      'latest',
      `update "${table}" set timestamp = '2026-01-01T00:00:00.000Z'`,
      `delete from "${table}" where name = '${names[3]}'`,
    ],
    'a gap in the middle, unordered': ['latest unordered'],
    'the last row missing': [
      'latest',
      `insert into "${table}" values ('${names[3]}', '2026-01-01T00:00:00.000Z')`,
      `update "${table}" set timestamp = '2026-01-01T00:00:00.000Z'`,
      `delete from "${table}" where name = '${names.at(-1)}'`,
    ],
  };
  return Object.entries(steps);
};

const transcripts = async (admin) => {
  const vectors = [];
  for (const [set, { table, lockTable }] of Object.entries(sets)) {
    const database = 'oracle_migrator';
    await admin.unsafe(`drop database if exists ${database} with (force)`);
    await admin.unsafe(`create database ${database}`);
    const log = [];
    const db = openDatabase(database, ({ query }) => log.push(query));
    const migrations = await loadMigrations(set);
    const names = Object.keys(migrations);

    for (const [name, [goal, argument, ...rest]] of scenarios(names, table)) {
      const preparation = goal === 'to' ? rest : [argument, ...rest].filter(Boolean);
      for (const sql of preparation) {
        await db.executeQuery(kysely.CompiledQuery.raw(sql));
      }
      log.length = 0;
      const migrator = new Migrator({
        db,
        provider: { getMigrations: async () => migrations },
        migrationTableName: table,
        migrationLockTableName: lockTable,
        allowUnorderedMigrations: goal === 'latest unordered',
      });
      const run = {
        to: () => migrator.migrateTo(argument),
        up: () => migrator.migrateUp(),
        down: () => migrator.migrateDown(),
        latest: () => migrator.migrateToLatest(),
        'latest unordered': () => migrator.migrateToLatest(),
      };
      const { error, results } = await run[goal]();
      const statements = log.map(({ sql, parameters }) => {
        if (INTROSPECTION.test(sql)) return ['<introspection>'];
        if (/^[A-Z]/.test(sql)) return [digest(sql)];
        return [sql, ...parameters.map((value) => (TIMESTAMP.test(value) ? '<now>' : String(value)))];
      });
      vectors.push([
        set,
        name,
        { preparation, goal, argument: goal === 'to' ? argument : null },
        {
          error: error ? String(error) : null,
          results: results?.map(({ migrationName, direction, status }) => [migrationName, direction, status]) ?? null,
          statements,
        },
      ]);
    }
    const introspection = log.find(({ sql }) => INTROSPECTION.test(sql));
    vectors.push([set, 'introspection', introspection.sql, introspection.parameters.map(String)]);
    await db.destroy();
    await admin.unsafe(`drop database ${database}`);
  }
  return vectors;
};

const admin = postgres(connection('postgres'));
await writeFile(join(fixtures, 'migrations.jsonl'), lines(await statementDigests()));
await writeFile(join(fixtures, 'placement.jsonl'), lines(await placementVectors()));
await writeFile(join(fixtures, 'migrator.jsonl'), lines(await transcripts(admin)));
await admin.end();
