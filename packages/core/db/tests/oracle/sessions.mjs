import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseRepository, inTransaction } from './repositories.mjs';
import { fixtures, kysely, lines, openDatabase } from './toolchain.mjs';

const raise = (code) => `do $$ begin raise exception 'raised' using errcode = '${code}'; end $$`;
const raiseUntil = (attempt) =>
  `do $$ begin if nextval('oracle_attempts') < ${attempt} then raise exception 'raised' using errcode = '40P01'; end if; end $$`;

const setup = [
  'drop schema if exists oracle_sessions cascade',
  'drop sequence if exists oracle_attempts',
  'create sequence oracle_attempts',
  'create schema oracle_sessions',
  'create table oracle_sessions.parents (id int4 primary key)',
  `create table oracle_sessions.children (
     id int4 references oracle_sessions.parents (id) deferrable initially deferred)`,
  `create function oracle_sessions.deadlock() returns trigger language plpgsql as $$
     begin raise exception 'deadlock at commit' using errcode = '40P01'; end $$`,
  'create table oracle_sessions.victims (id int4)',
  'create table oracle_sessions.steps (id int4 generated always as identity, name text)',
  `create constraint trigger deadlocks after insert on oracle_sessions.victims
     deferrable initially deferred for each row execute function oracle_sessions.deadlock()`,
];

const transactions = [
  { name: 'commits', statements: ['select 1', 'select 2'] },
  { name: 'rolls back a failed statement', statements: ['select 1', 'select 1/0', 'select 2'] },
  { name: 'rolls back when the operation throws', statements: ['select 1'], throws: 'boom' },
  { name: 'commits after a swallowed error', statements: ['select 1/0', 'select 2'], swallows: true },
  { name: 'does not retry deadlocks by default', statements: [raise('40P01')] },
  { name: 'gives up after three deadlocks', statements: ['select 1', raise('40P01')], retryDeadlocks: true },
  { name: 'retries until the deadlock is gone', statements: ['select 1', raiseUntil(3)], retryDeadlocks: true },
  { name: 'does not retry a serialization failure', statements: [raise('40001')], retryDeadlocks: true },
  { name: 'does not retry a thrown error', statements: ['select 1'], throws: 'boom', retryDeadlocks: true },
  { name: 'retries a thrown deadlock error', statements: [], throws: 'boom', code: '40P01', retryDeadlocks: true },
  {
    name: 'does not retry a thrown object that is no error',
    statements: [],
    throws: 'boom',
    code: '40P01',
    isPlainObject: true,
    retryDeadlocks: true,
  },
  { name: 'reports a failed commit', statements: ['insert into oracle_sessions.children values (1)'] },
  {
    name: 'retries a deadlock at commit',
    statements: ['insert into oracle_sessions.victims values (1)'],
    retryDeadlocks: true,
  },
  { name: 'runs a statement', statements: ["insert into oracle_sessions.steps (name) values ('remembered')"] },
  {
    name: 'runs statements issued at once in the order of the calls',
    statements: [
      "insert into oracle_sessions.steps (name) values ('new') returning id",
      "insert into oracle_sessions.steps (name) values ('remembered')",
    ],
    concurrent: true,
    rows: 'select name from oracle_sessions.steps order by id',
  },
  {
    name: 'fails every statement issued after a failed one',
    statements: ['select 1/0', "insert into oracle_sessions.steps (name) values ('remembered')"],
    concurrent: true,
    rows: 'select name from oracle_sessions.steps order by id',
  },
  { name: 'joins an open transaction', statements: ['select 1', raise('40P01')], retryDeadlocks: true, nested: true },
];

const locks = [
  { name: 'unkeyed', id: 67, statements: ['select 1'] },
  { name: 'keyed', id: 926, key: 'user-1', statements: ['select 1'] },
  { name: 'operation throws', id: 926, key: 'user-1', statements: ['select 1'], throws: 'boom' },
  { name: 'statement fails', id: 67, statements: ['select 1/0'] },
  { name: 'try', id: 621, attempt: true, statements: ['select 1'] },
  { name: 'try and throw', id: 621, attempt: true, statements: ['select 1'], throws: 'boom' },
  { name: 'try while held', id: 4242, attempt: true, held: true, statements: ['select 1'] },
];

const transcript = [];
const db = openDatabase(undefined, ({ query }) => transcript.push(['main', query.sql, [...query.parameters]]));
const run = (target, sql) => target.executeQuery(kysely.CompiledQuery.raw(sql));

const observe = async (operation) => {
  transcript.length = 0;
  const outcome = await operation().then(
    (value) => ({ value: value ?? null }),
    (error) => ({ error: String(error) }),
  );
  return { ...outcome, transcript: [...transcript] };
};

const operation =
  ({ statements, throws, code, isPlainObject, swallows, concurrent }, calls) =>
  async (target) => {
    calls.count++;
    if (concurrent) {
      const outcomes = await Promise.allSettled(statements.map((sql) => run(target, sql)));
      return outcomes.map(({ reason }) => (reason ? String(reason) : null));
    }
    for (const sql of statements) {
      await (swallows ? run(target, sql).catch(() => {}) : run(target, sql));
    }
    if (throws) {
      throw isPlainObject ? { message: throws, code } : Object.assign(new Error(throws), code && { code });
    }
    return calls.count;
  };

for (const sql of setup) {
  await run(db, sql);
}

const vectors = setup.map((sql) => ['setup', sql]);
for (const scenario of transactions) {
  await run(db, 'alter sequence oracle_attempts restart');
  const calls = { count: 0 };
  const options = { retryDeadlocks: scenario.retryDeadlocks ?? false };
  const work = operation(scenario, calls);
  const outcome = await observe(() =>
    scenario.nested
      ? inTransaction(db, (transaction) => inTransaction(transaction, work, options))
      : inTransaction(db, work, options),
  );
  const rows = scenario.rows && { rows: (await run(db, scenario.rows)).rows.map(({ name }) => name) };
  vectors.push(['transaction', scenario, { calls: calls.count, ...outcome, ...rows }]);
}

const holder = openDatabase();
await holder.connection().execute(async (connection) => {
  await run(connection, 'select pg_advisory_lock(4242)');
  const repository = new DatabaseRepository(db, {});
  await repository.locks.destroy();
  repository.locks = openDatabase(undefined, ({ query }) =>
    transcript.push(['locks', query.sql, [...query.parameters]]),
  );

  for (const scenario of locks) {
    const calls = { count: 0 };
    const work = () => operation(scenario, calls)(db);
    const outcome = await observe(() => {
      if (scenario.attempt) {
        return repository.tryWithLock(scenario.id, work);
      }
      return scenario.key === undefined
        ? repository.withLock(scenario.id, work)
        : repository.withLock(scenario.id, scenario.key, work);
    });
    vectors.push(['lock', scenario, { calls: calls.count, ...outcome }]);
  }
  await repository.locks.destroy();
  await run(connection, 'select pg_advisory_unlock(4242)');
});
await holder.destroy();

await run(db, 'drop schema oracle_sessions cascade');
await run(db, 'drop sequence oracle_attempts');
await db.destroy();
await writeFile(join(fixtures, 'sessions.jsonl'), lines(vectors));
