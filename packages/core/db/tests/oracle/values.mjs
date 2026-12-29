import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtures, kysely, lines, openDatabase, tag } from './toolchain.mjs';

process.env.TZ = 'UTC';

const timestamps = [
  '2026-01-02 03:04:05.123456+00',
  '2026-01-02 03:04:05.12+00',
  '2026-01-02 03:04:05.129999+00',
  '2026-01-02 03:04:05+00',
  '1969-12-31 23:59:59.999999+00',
  '1969-12-31 23:59:59.000001+00',
  '1970-01-01 00:00:00+00',
  '1900-02-28 12:00:00.5+00',
  '0999-12-31 23:59:59.999999+00',
  '0101-01-01 00:00:00+00',
  '0100-01-01 00:00:00+00',
  '0099-12-31 23:59:59.999999+00',
  '0049-02-28 01:02:03.004+00',
  '0032-01-02 03:04:05+00',
  '0031-12-31 23:59:59.5+00',
  '0021-05-14 13:04:05.651579+00',
  '0013-01-13 00:00:00+00',
  '0012-11-10 09:08:07.654321+00',
  '0009-03-08 07:41:02.1+00',
  '0002-02-28 00:00:00+00',
  '0050-06-01 00:00:00.75+00',
  '0001-01-01 00:00:00+00',
  '0001-12-31 23:59:59 BC',
  '0044-03-15 12:00:00+00 BC',
  '9999-12-31 23:59:59.999999+00',
  '10000-01-01 00:00:00+00',
  '12026-01-01 00:00:00+00',
  '99999-01-01 00:00:00.5+00',
  '100000-01-01 00:00:00+00',
  '275760-09-13 00:00:00+00',
  '275760-09-13 00:00:00.000001+00',
  '275760-09-13 00:00:00.001+00',
  '294276-12-31 23:59:59.999999+00',
  'infinity',
  '-infinity',
];

const casts = {
  bool: ['true', 'false'],
  int2: ['0', '-32768', '32767'],
  int4: ['0', '-2147483648', '2147483647'],
  int8: ['0', '-1', '9007199254740993', '-9223372036854775808', '9223372036854775807'],
  oid: ['0', '4294967295'],
  float4: ['0', '-0', '0.1', '1.5', '3.4028235e38', '1e-45', '16777216', 'NaN', 'Infinity', '-Infinity'],
  float8: ['0', '-0', '0.1', '1e21', '1.7976931348623157e308', '5e-324', '123456789.125', 'NaN', 'Infinity'],
  numeric: [
    '0',
    '0.0',
    '0.000',
    '1.0',
    '-1.50',
    '10000',
    '10000.0001',
    '12345678901234567890.123456789',
    '0.00001',
    '0.000012345600',
    '-0.1',
    '1e30',
    '1e-30',
    '99990000',
    'NaN',
    'Infinity',
    '-Infinity',
  ],
  text: ['', 'plain', 'quote " back \\ comma , brace {}', 'é 漢 😀', 'NULL', 'line\nbreak'],
  varchar: ['', 'x'],
  'char(5)': ['ab'],
  '"char"': ['a', ''],
  name: ['pg_class'],
  uuid: ['A0EEBC999C0B4EF8BB6D6BB9BD380A11', '{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}'],
  date: [
    '2026-01-02',
    '1969-12-31',
    '0050-01-01',
    '9999-12-31',
    '12026-01-01',
    '0044-03-15 BC',
    'infinity',
    '-infinity',
  ],
  timestamp: ['2026-01-02 03:04:05.123456', '1969-12-31 23:59:59.9999', 'infinity'],
  timestamptz: timestamps,
  oracle_mood: ['happy', 'very sad, "really"'],
  json: [
    'null',
    '1.0',
    '1e2',
    '-0',
    '-0.0',
    '9007199254740993',
    '18446744073709551615',
    '0.1',
    '4.35',
    '9.5367431640625e-7',
    '2.2250738585072011e-308',
    '1e400',
    '-1e400',
    '123456789012345678901234567890',
    '"text"',
    '"\\u00e9\\ud83d\\ude00\\n\\t\\"\\\\\\/\\b\\f\\r"',
    ' { "b" : 1 , "a" : [ ] , "b" : { } } ',
    '{"2":1,"10":2,"1":3,"z":null,"a":true,"":false}',
    '[[],[1,[2,"3"]],{"a":{"b":[null]}}]',
  ],
  jsonb: [
    'null',
    '1.0',
    '1e2',
    '1.10',
    '-0',
    '9007199254740993',
    '1e400',
    '1e-400',
    '"\\u00e9"',
    '{"bbb":1,"aa":2,"c":3,"a":4,"a":5}',
    '{"when":"2026-01-02T03:04:05.123456+00:00"}',
  ],
  'text[]': [
    '{}',
    '{a,b}',
    '{"a b","c,d","e\\"f","g\\\\h",""}',
    '{NULL,"NULL",x}',
    '{{a,b},{c,NULL}}',
    '{{{a}},{{b}}}',
  ],
  'varchar[]': ['{}', '{one,two}'],
  'uuid[]': ['{}', '{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11,A0EEBC999C0B4EF8BB6D6BB9BD380A12}', '{NULL}'],
  'int4[]': ['{}', '{1,-2,3}', '{1,NULL}', '{{1,2},{3,4}}'],
  'int8[]': ['{1,9007199254740993,NULL}'],
  'numeric[]': ['{1.10,2,NaN}'],
  'bool[]': ['{t,f,NULL}'],
  'float8[]': ['{0.1,NaN,1e300}'],
  'timestamptz[]': ['{"2026-01-02 03:04:05.123456+00",NULL,infinity}'],
  'jsonb[]': ['{"{\\"a\\": 1}","[1.0]","\\"x\\""}'],
  'oracle_mood[]': ['{happy,"very sad, \\"really\\"",NULL}'],
};

const expressions = [
  'null',
  "'untyped'",
  'count(*)',
  'sum(1::int4)',
  'sum(1::int8)',
  'avg(3::int4)',
  'max(null::int4)',
  'pg_advisory_unlock_all()',
  "jsonb_build_object('at', timestamptz '2026-01-02 03:04:05.12+00', 'size', 9007199254740993::int8)",
  "json_build_object('at', timestamptz '2026-01-02 03:04:05.123456+00', 'size', 9007199254740993::int8)",
  "(select coalesce(json_agg(agg), '[]') from (select 1 as a, 'x' as b) as agg)",
  "array(select unnest(array['a','b']))",
  "'{{}}'::text[]",
];

const setup = openDatabase();
await kysely.sql`drop type if exists oracle_mood`.execute(setup);
await kysely.sql`create type oracle_mood as enum ('happy', 'very sad, "really"')`.execute(setup);
await setup.destroy();

const db = openDatabase();
const run = async (sql) => {
  const { rows } = await db.executeQuery(kysely.CompiledQuery.raw(sql));
  return tag(rows[0].value);
};

const vectors = [];
for (const [type, inputs] of Object.entries(casts)) {
  for (const input of [...inputs, null]) {
    const literal = input === null ? 'null' : `'${input.replaceAll("'", "''")}'`;
    const sql = `select ${literal}::${type} as value`;
    vectors.push([sql, await run(sql)]);
  }
}
for (const expression of expressions) {
  const sql = `select ${expression} as value`;
  vectors.push([sql, await run(sql)]);
}
await kysely.sql`drop type oracle_mood`.execute(db);
await db.destroy();

await mkdir(fixtures, { recursive: true });
await writeFile(join(fixtures, 'values.jsonl'), lines(vectors));
