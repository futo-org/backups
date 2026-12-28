import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import { describeError, fixtures, kysely, lines, materialize, openDatabase, tag } from './toolchain.mjs';

const setup = [
  'drop schema if exists oracle cascade',
  'create schema oracle',
  "create type oracle.mood as enum ('happy', 'sad')",
  `create table oracle.parents (id uuid primary key default gen_random_uuid(), name text not null unique)`,
  `create table oracle.samples (
     id int4 generated always as identity primary key,
     "parentId" uuid references oracle.parents (id),
     small int2, whole int4, big int8, real float8, exact numeric, flag bool, label varchar(4), body text,
     at timestamptz, document jsonb, raw json, tags text[], ids uuid[], mood oracle.mood,
     constraint "samples_whole_check" check (whole <> 13))`,
  `insert into oracle.parents values ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', 'first')`,
  `create function oracle.fail(code text) returns int language plpgsql as $$
     begin raise exception 'raised' using errcode = code, detail = 'the detail', hint = 'the hint'; end $$`,
];

const insert = (column, ...params) => [
  `insert into oracle.samples ("${column}") values ($1) returning "${column}"`,
  params,
];
const at = Date.parse('2026-01-02T03:04:05.120Z');
const id = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

const queries = [
  insert('whole', ['number', '7']),
  insert('whole', ['text', '7']),
  insert('whole', ['number', '1.5']),
  insert('whole', ['number', '2147483648']),
  insert('whole', ['number', '13']),
  insert('whole', ['null']),
  insert('whole', ['text', '']),
  insert('small', ['number', '40000']),
  insert('big', ['number', '9007199254740991']),
  insert('big', ['text', '9223372036854775807']),
  insert('big', ['number', '1e21']),
  insert('real', ['number', '0.1']),
  insert('real', ['number', '1e-7']),
  insert('real', ['number', 'NaN']),
  insert('exact', ['number', '1e21']),
  insert('exact', ['text', '1.500']),
  insert('flag', ['bool', true]),
  insert('flag', ['bool', false]),
  insert('label', ['text', 'four']),
  insert('label', ['text', 'fives']),
  insert('body', ['text', '']),
  insert('body', ['text', 'é 漢 😀 \' " \\ $1']),
  insert('body', ['text', 'nul\0byte']),
  insert('body', ['number', '1e21']),
  insert('at', ['date', at]),
  insert('at', ['date', -1]),
  insert('at', ['date', Date.UTC(9999, 11, 31, 23, 59, 59, 999)]),
  insert('at', ['date', Date.UTC(12026, 0, 1)]),
  insert('at', ['text', '2026-01-02T03:04:05.123456Z']),
  insert('at', ['text', '2026-01-02 03:04:05.999999+02']),
  insert('at', ['text', '2026-01-02']),
  insert('at', ['text', '10000-01-01T00:00:00Z']),
  insert('at', ['text', 'infinity']),
  insert('at', ['text', '']),
  insert('flag', ['text', 'true']),
  insert('flag', ['number', '1']),
  insert('document', ['text', '{"a":1}']),
  insert('document', ['text', 'é"\\\n']),
  insert('document', ['json', true]),
  insert('raw', ['text', 'null']),
  insert('parentId', ['text', id]),
  insert('parentId', ['text', '{A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11}']),
  insert('parentId', ['text', 'a0eebc999c0b4ef8bb6d6bb9bd380a11']),
  insert('parentId', ['text', 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11']),
  insert('parentId', ['text', 'not-a-uuid']),
  insert('document', ['json', { b: 1.5, a: [null, 'x', { c: true }], 10: 1, 2: 2 }]),
  insert('document', ['json', 'just text']),
  insert('document', ['json', '5']),
  insert('document', ['json', 5]),
  insert('document', ['json', []]),
  insert('document', ['number', '5']),
  insert('document', ['number', '1.5']),
  insert('document', ['number', '1e21']),
  insert('document', ['number', '-0']),
  insert('document', ['number', 'NaN']),
  insert('raw', ['number', '7']),
  insert('raw', ['number', 'Infinity']),
  insert('at', ['number', '1767323045120']),
  insert('at', ['number', '1.9']),
  insert('at', ['number', 'NaN']),
  insert('label', ['number', '12']),
  insert('flag', ['number', '0']),
  insert('raw', ['json', { b: 1, a: 'é"\\\n\u0001' }]),
  insert('tags', ['array', []]),
  insert('tags', ['array', ['a', 'b c', 'd,e', '"', '\\', '', '{}', 'null', 'é']]),
  insert('ids', ['array', [id]]),
  insert('ids', ['array', ['nope']]),
  insert('mood', ['text', 'sad']),
  insert('mood', ['text', 'angry']),
  ['insert into oracle.parents (name) values ($1)', [['text', 'first']]],
  [
    'insert into oracle.parents (id, name) values ($1, $2)',
    [['text', 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'], ['null']],
  ],
  ['delete from oracle.parents where id = $1', [['text', id]]],
  ['select id, name from oracle.parents where id = any($1)', [['array', [id, 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11']]]],
  ['select id from oracle.parents where id = $1', [['text', 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11']]],
  ['select id from oracle.parents where id = $1', [['null']]],
  [
    'select name from oracle.parents where name in ($1, $2) order by name limit $3 offset $4',
    [
      ['text', 'first'],
      ['text', 'x'],
      ['number', '5'],
      ['number', '0'],
    ],
  ],
  ['select name from oracle.parents limit $1', [['number', '-1']]],
  ['select name from oracle.parents where name like $1', [['text', '%\\_%']]],
  [
    'select case when name = $1 then $2 else $3 end as value from oracle.parents',
    [['text', 'first'], ['text', 'yes'], ['null']],
  ],
  ['select hashtext($1) as value', [['text', 'registration:sub']]],
  ['select $1 as value', [['text', 'untyped']]],
  ['select $1 as value', [['number', '12']]],
  ['select $1 as value', [['bool', true]]],
  ['select $1 as value', [['date', at]]],
  ['select $1 as value', [['null']]],
  ['select $1::date as value', [['text', '2026-01-02T23:59:59.999-05:00']]],
  ['select $1::timestamptz as value', [['date', Date.UTC(275760, 8, 13)]]],
  [
    'select $1::int4 + $2::int4 as value, $1::int4 as value',
    [
      ['number', '1'],
      ['number', '2'],
    ],
  ],
  ['select 1 as "a", 2 as "a"', []],
  [
    'select jsonb_build_object($1::text, $2::int4) as value',
    [
      ['text', 'k'],
      ['number', '3'],
    ],
  ],
  [
    'select "tags" && $1::varchar[] as value from oracle.samples where "tags" is not null order by id',
    [['array', ['a']]],
  ],
  ['select at < $1 as value from oracle.samples where at is not null order by id', [['date', at + 1]]],
  [
    'update oracle.samples set body = $1 where whole = $2',
    [
      ['text', 'changed'],
      ['number', '7'],
    ],
  ],
  [
    'update oracle.samples set body = $1 where whole = $2 returning whole, body',
    [
      ['text', 'again'],
      ['number', '7'],
    ],
  ],
  ['update "oracle"."samples" set  where "id" = $1', [['number', '1']]],
  ['select 1 where 1 in ()', []],
  ['insert into oracle.samples () values ()', []],
  ['delete from oracle.samples where whole = $1', [['number', '7']]],
  ['select * from oracle.missing', []],
  ['select missing from oracle.samples', []],
  ['select 1 from oracle.samples where missing = $1', [['number', '1']]],
  ['select 1/0 as value', []],
  ['select 1/$1::int4 as value', [['number', '0']]],
  ['select oracle.fail($1)', [['text', '40P01']]],
  ['select oracle.fail($1)', [['text', 'P0001']]],
  ['selec 1', []],
  ['', []],
  ['select null::oracle.mood as value', []],
  ['select 1 as value from generate_series(1, 3)', []],
];

const failures = [];
const db = openDatabase(undefined, ({ level }) => failures.push(level));
const raw = (sql, params = []) => db.executeQuery(kysely.CompiledQuery.raw(sql, materialize(params)));

for (const statement of setup) {
  await raw(statement);
}

const vectors = [];
for (const [sql, params] of queries) {
  const outcome = await raw(sql, params).then(
    ({ rows, numAffectedRows }) => ({
      rows: rows.map((row) => tag(row)[1]),
      affected: numAffectedRows === undefined ? null : Number(numAffectedRows),
    }),
    (error) => ({ error: describeError(error) }),
  );
  vectors.push([sql, params, outcome]);
}
await raw('drop schema oracle cascade');
await db.destroy();

const describeConnectionError = (error) => {
  const { class: name, text, message, code } = describeError(error);
  const { query, parameters, args, types, ...fields } = error;
  if (fields.errno === -os.constants.errno[code]) {
    fields.errno = 'native';
  }
  const errors = error instanceof AggregateError ? error.errors.map(describeConnectionError) : undefined;
  return {
    class: name,
    text,
    message,
    code,
    fields: Object.entries(fields).map(([key, value]) => [key, tag(value)]),
    errors,
  };
};

const attempt = async (options) => {
  const target = openDatabase(options.database, undefined, options);
  const outcome = await target
    .executeQuery(kysely.CompiledQuery.raw('select 1'))
    .then(() => null, describeConnectionError);
  void target.destroy();
  return outcome;
};
const port = 1;
const connections = [];
for (const [label, options] of [
  ['refused', { host: '127.0.0.1', port }],
  ['refused by name', { host: 'localhost', port }],
  ['unknown host', { host: 'nowhere.invalid', port }],
  ['wrong password', { password: 'wrong' }],
  ['missing database', { database: 'nowhere' }],
]) {
  connections.push([label, await attempt(options)]);
}

const reply = (type, body) => {
  const head = Buffer.from([type.charCodeAt(0), 0, 0, 0, 0]);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, Buffer.from(body, 'latin1')]);
};
const READY = Buffer.concat([reply('R', '\0\0\0\0'), reply('Z', 'I')]);
const NO_ARRAY_TYPES = Buffer.concat(
  [
    ['1', ''],
    ['t', '\0\0'],
    ['n', ''],
    ['2', ''],
    ['C', 'SELECT 0\0'],
    ['Z', 'I'],
  ].map(([type, body]) => reply(type, body)),
);
for (const [label, refusals, greeting, ending] of [
  ['reset at startup', 0, undefined, 'resetAndDestroy'],
  ['closed twice at startup, then reset', 2, undefined, 'resetAndDestroy'],
  ['closed by a query', 0, READY, 'end'],
  ['reset by a query', 0, READY, 'resetAndDestroy'],
]) {
  let accepted = 0;
  const server = createServer((socket) => {
    accepted++;
    socket.on('error', () => {});
    socket.once('data', () => {
      if (accepted <= refusals) {
        return socket.end();
      }
      if (!greeting) {
        return socket[ending]();
      }
      socket.write(greeting);
      socket.once('data', () => {
        socket.write(NO_ARRAY_TYPES);
        socket.once('data', () => socket[ending]());
      });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const served = server.address().port;
  const outcome = await attempt({ host: '127.0.0.1', port: served });
  connections.push([label, JSON.parse(JSON.stringify(outcome).replaceAll(String(served), '{port}'))]);
  server.close();
}

const victim = openDatabase(undefined, undefined, { max: 1 });
const killer = openDatabase();
const sleeping = victim
  .executeQuery(kysely.CompiledQuery.raw('select pg_sleep(30), $1::text as marker', ['victim']))
  .catch(describeConnectionError);
await new Promise((resolve) => setTimeout(resolve, 500));
await killer.executeQuery(
  kysely.CompiledQuery.raw(
    `select pg_terminate_backend(pid) from pg_stat_activity where query like 'select pg_sleep(30), $1::text as marker%' and pid <> pg_backend_pid()`,
  ),
);
connections.push(['terminated', await sleeping]);
await killer.destroy();

await writeFile(join(fixtures, 'queries.jsonl'), lines([...setup.map((sql) => ['setup', sql]), ...vectors]));
await writeFile(join(fixtures, 'connections.jsonl'), lines(connections));
process.exit();
