import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { generators, randomSource, ZONES } from './cases.mjs';
import { record } from './oracle.mjs';
import { zoneNames } from './zone-names.mjs';

process.env.TZ = 'UTC';
const directory = join(import.meta.dirname, '../fixtures');

const write = async (name, cases) => {
  const lines = new Set();
  for (const input of cases) {
    lines.add(await record(...input));
  }
  writeFileSync(join(directory, `${name}.jsonl`), `${[...lines].join('\n')}\n`);
};
const each = (name, list) => list.map((input) => [name, ...(Array.isArray(input) ? input : [input])]);
const product = (name, ...lists) =>
  lists.reduce((rows, list) => rows.flatMap((row) => list.map((item) => [...row, item])), [[name]]);

const random = randomSource(1);
await write(
  'random',
  Object.keys(generators).flatMap((name) =>
    Array.from({ length: 60 }, () => [name, ...generators[name](random)]).filter(
      (input) => input.join('').length < 400,
    ),
  ),
);

const parameters = (count) => Array.from({ length: count }, (_, index) => `p${index}`).join('&');
const items = (count) => Array.from({ length: count }, () => 'a=1').join('&');
await write('parsing', [
  ...each('json', [
    '',
    ' ',
    '{',
    '[',
    '"',
    '[1,]',
    '{"a":1,}',
    '{"a"}',
    '{a:1}',
    "{'a':1}",
    'nul',
    'undefined',
    'NaN',
    '[1 2]',
    '{"a":1 "b":2}',
    '"\t"',
    String.raw`"\x"`,
    String.raw`"\u12"`,
    '"abc',
    '1 1',
    '\uFEFF{}',
    '{"b":1,"a":2,"1":3,"0":4,"a":5}',
    '{"__proto__":{"a":1}}',
    `{"text":"${'x'.repeat(60)}",}`,
    `${'x'.repeat(60)}`,
    `[${'1,'.repeat(40)}]`,
    `[${'['.repeat(900)}${']'.repeat(900)}]`,
    '['.repeat(1000),
  ]),
  ...each('jsonBody', [
    '',
    ' ',
    '1',
    '"a"',
    'null',
    'true',
    ' {}',
    '\u00A0{}',
    'x{}',
    '[]',
    '{"a":1',
    '\n[1',
    'hello',
    '#',
  ]),
  ...each('urlencoded', [items(100), items(101), parameters(1000), parameters(1001)]),
  ...each(
    'urlencoded',
    [32, 33].map((depth) => `a${'[b]'.repeat(depth)}=1`),
  ),
  ...each('querystring', [
    parameters(1001),
    'a=1&a=2',
    'a[]=1',
    '&&=',
    'a',
    '=a',
    'a==b',
    'a=%',
    'a+b=c+d',
    '__proto__=1',
  ]),
]);

const hosts = [
  'xn--a',
  'xn--',
  'a.xn--zzzzz.',
  'XN--Bcher-KVA:80',
  'xn--a.1',
  'xn--%41',
  'xn--a|b',
  'xn--é',
  'é.xn--a',
  'é.xn--xn--a-ecp',
  'xn--bcher-kva',
];
const files = [
  'file:////x',
  'file:////a/..//b',
  'file:///C|/../x',
  'file:c|\\y',
  'file://localhost/x',
  'file://h/%2e%2E/x',
  'file:\\\\h\\p',
  'file:',
  'file:?q',
  'FILE:/..//a',
];
const others = [
  'foo:/.//x',
  'foo:/a/..//x',
  'foo://',
  'foo://:80',
  'foo://@',
  'data:a  ',
  'data:a  #b',
  "a:b?'",
  "http:?'",
  'http:a@b',
  'http:///a',
  'http://a@/',
  'http://a:65536',
  'http://a:080',
  'blob:https://a.b:1/c',
  'blob:ftp://a/',
];
const references = [
  '',
  '#h',
  '?q',
  'x',
  '/x',
  '//h',
  '\\\\h',
  '\\h',
  '///x',
  '/.//x',
  '../..',
  'C|/a',
  '/C:',
  '//',
  'http:',
  'http:x',
  'file:x',
  'file:',
  'foo:x',
  'xn--a:80',
];
const bases = [
  'http://u:p@a.b:8/c/d?e#f',
  'file:///C:/x/y?q',
  'file://h/x',
  'file:////x',
  'foo:/a/b',
  'foo://h',
  'foo:///a',
  'mailto:a@b',
];
await write('urls', [
  ...each('url', [...hosts.map((host) => `http://${host}/`), ...files, ...others]),
  ...product('urlJoin', bases, references),
  ...product('urlSetHash', [...bases, 'http://a/?q', 'data:a  '], ['', '#', 'x', '#x', '##', ' a b\t', 'é"<>`{']),
  ...product(
    'urlSetParts',
    [...bases, 'data:a  '],
    ['u:'],
    ['@p'],
    ['', '//x', '\\a', 'x?#', 'C|', '/..'],
    ['', '?', '\t', "#'"],
  ),
]);

const powers = Array.from({ length: 36 }, (_, index) => index - 12);
const values = powers
  .flatMap((power) => [`1e${power}`, `-1.5e${power}`, `9.9999e${power}`, `1.2345678901234567e${power}`])
  .map((value) => String(Number(value)));
const texts = [
  '',
  ' ',
  '12abc',
  '0x10',
  '0X1f',
  '1e3',
  ' 12 ',
  ' 12\uFEFF',
  '1_0',
  '+5',
  '-0x10',
  'Infinity',
  '-Infinity',
  'infinity',
  '.5',
  '5.',
  '.',
  '0b11',
  '0o17',
  '１',
  '1e400',
  '1e-400',
  'NaN',
  '--1',
];
const bytes = [
  0, 1, 999, 1000, 1004, 1005, 1006, 1015, 1025, 1035, 1045, 1055, 999_994, 999_995, 999_999, 1_000_000, 1_005_000,
  1_115_000, 999_999_999, 1e12, 999_999_999_999_999, 1e15, 1.5e18, 1.234567e21,
];
const currencies = Intl.supportedValuesOf('currency');
await write('numbers', [
  ...each('numberToString', values),
  ...product('toFixed', values, [0, 2, 12]),
  ...product('formatDecimal', [...values, ...bytes], [0, 2]),
  ...each('toLocaleString', values),
  ...each('round', [
    -0.5,
    0.5,
    1.5,
    2.5,
    -1.5,
    -2.5,
    '0.49999999999999994',
    '4503599627370495.5',
    9_007_199_254_740_992,
  ]),
  ...each('decimalThousands', bytes.slice(1)),
  ...['toNumber', 'parseFloat', 'parseInt', 'parseIntDecimal'].flatMap((name) => each(name, texts)),
  ...product('formatCurrency', [1234.56, -5], currencies),
  ...each('currencyDigits', currencies),
  ...product('formatCurrency', [1], ['', 'us', 'usdd', 'u1d', 'zzz']),
  ...product('formatCurrency', [Number.NaN, Infinity, -Infinity], ['usd', 'cad', 'kwd', 'xof', 'ſek']),
]);

const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const pairs = letters.flatMap((first) => letters.map((second) => first + second));
const sortable = [
  '',
  '1@x',
  '10@x',
  '9@x',
  'a',
  'a b',
  'a_b@c',
  'a-b@c',
  'a.b@c',
  'a@b.c',
  'A@b.c',
  'ａ@x',
  'a+b@c',
  'ab@c',
  'ea@x',
  'éa@x',
  'eb@x',
  'ss@x',
  'ß@x',
  'zoe@x',
  'Zoe@x',
  'Ω@x',
  'я@x',
  '日本@x',
  '纪录',
  '计划',
  '备份',
  '最近',
  '徼',
  '𠀀',
  '㐀',
  '㈱',
  '⼀',
];
const jobKeys = [
  'europe/paris 0 1 * * *',
  'Europe/Paris 0 1 * * *',
  'UTC @daily',
  'UTC */5 * * * *',
  'UTC 0 1 * * *',
  'UTC 1-5 * * * *',
  'UTC 1,5 * * * *',
  'UTC 1/5 * * * *',
  'UTC 10 * * * *',
  'UTC 9 * * * *',
];
await write('locale', [
  ...each('localeRegion', [...pairs, '', 'U', 'us', 'USA', '419', '1', 'u1', '840', '830', '999']),
  ...each('regionName', [...pairs, 'us', '419', '001']),
  ...product('localeCompare', sortable, sortable),
  ...product('localeCompare', jobKeys, jobKeys),
  ...each('toUpperCase', ['a\u{1DF49}σ', '\u{1DF95}ß', '\u0277a\uAB4C', 'aΣ\u{1DF40}']),
  ...each('toLowerCase', ['A\u{1DF48}ΑΣ', 'ΑΣ\uA7DD', '\uAB6CΣ', '\u{1DF40}\u{1DF42}Σ']),
]);

const seconds = [
  0, 1, 499, 500, 999, 1499, 1500, 2500, 59_499, 59_500, 60_000, 3_599_999, 3_600_000, 3_661_000, 86_399_999,
  86_400_000, 90_061_000,
];
const days = [7, 27, 28, 29, 30, 35, 55, 56, 84, 335, 336, 337, 365, 400, 730].map((count) => count * 86_400_000);
await write('time', [
  ...each('isValidIana', [
    ...zoneNames,
    'europe/paris',
    'GMT+1',
    '+01:00',
    '+25:00',
    '+0100',
    '-0530',
    'Z',
    '',
    ' UTC',
    'EST5',
  ]),
  ...product(
    'zoneOffset',
    zoneNames.filter((name) => name !== 'Factory'),
    [Date.UTC(2026, 0, 15), Date.UTC(2026, 6, 15)],
  ),
  ...each('localZone', [
    ...zoneNames,
    'europe/paris',
    '',
    'America',
    'Foo/Bar',
    'posix/Asia/Kolkata',
    'right/UTC',
    'UTC0',
    'EST5',
    '/etc/localtime',
  ]),
  ...each('durationToHuman', [...seconds, ...days, -5, 2_419_201_000]),
  ...[
    '-000000',
    '-000000-01-01',
    '-000000 Jan 5 2027',
    '-000000T00:00Z',
    '-000001-01-01',
    '+000000-01-01',
    '2731Z+27576012:30',
    '1/5/2027Z+596523:59',
    '1/5/2027Z+596524:00',
    '1/5/2027Z+1193047:00',
  ].map((text) => ['parseDate', text, 'Europe/Paris']),
  ...[...'\t\n\v\f\r \u0085\u00A0\u200B\u2028\u2029\u3000\uFEFF'].flatMap((space) =>
    ['5 Jan 2027 12:30#', '5 Jan#2027 12:30', '2027-01-05#', '1/5/2027 12:30:30#PM'].map((text) => [
      'parseDate',
      text.replace('#', space),
      'Europe/Paris',
    ]),
  ),
]);

const sources = [
  '0 0 * * *',
  '30 2 * * *',
  '0 2 * * 0',
  '*/15 * * * *',
  '0 */6 * * *',
  '30 1 * * *',
  '0 0 31 * *',
  '0 0 29 2 *',
  '0 0 13 * 5',
  '*/10 * * * * *',
  '15 30 2 * * *',
  '0 0 * jan mon',
  '@weekdays',
  '0 0 30 2 *',
  '30 2 28-31 3 *',
];
const invalid = [
  '',
  ' @daily',
  '60 * * * *',
  '* * *',
  '*/0 * * * *',
  '5-1 * * * *',
  '0 0 ? * *',
  '0 0 L * *',
  '0 24 * * *',
  '* * * * * * *',
  '0 0 * * SUNDAY',
  '0  0 * * *',
  '5/20 * * * *',
];
const zones = ['UTC', 'Europe/Paris', 'America/New_York', 'Australia/Lord_Howe', 'Africa/Casablanca'];
const starts = [
  '2027-01-01T00:00:00.000Z',
  '2027-03-28T00:59:59.999Z',
  '2027-10-31T00:30:00.000Z',
  '2027-03-14T06:30:00.500Z',
  '2027-11-07T05:30:00.000Z',
  '2027-10-02T15:00:00.000Z',
];
const changeovers = [
  ['America/New_York', '2026-03-07T12:00Z', ['0 2 * * *', '15 2 * * *', '59 2 * * *', '0 */2 * * *']],
  ['America/Santiago', '2026-09-05T12:00Z', ['0 0 * * *']],
  ['America/New_York', '2026-10-31T12:00Z', ['30 1 * * *', '0 2 * * *', '30 2 * * *', '0 3 * * *', '0 * * * *']],
  ['Europe/Berlin', '2026-10-24T12:00Z', ['0 3 * * *', '30 2 * * *', '37 3 * * *', '0 * * * *']],
  ['Europe/London', '2026-10-24T12:00Z', ['0 2 * * *', '37 3 * * *']],
  ['Europe/Helsinki', '2026-10-24T12:00Z', ['37 3 * * *']],
  ['Australia/Lord_Howe', '2026-10-03T00:00Z', ['0 2 * * *', '30 2 * * *']],
];
const runs = [];
for (const [zone, start, list] of changeovers) {
  for (const source of list) {
    for (let index = 0, at = Date.parse(start); index < (source.startsWith('0 *') ? 30 : 5); index++) {
      const run = ['cronNext', source, zone, at, at];
      runs.push(run);
      at = Date.parse(JSON.parse(await record(...run))[2]);
    }
  }
}
await write('cron', [
  ...each('cronParse', [...sources, ...invalid]),
  ...each('cronParse', [
    '99999999999999999999999-18446744073709551616 * * * *',
    '9007199254740993-9007199254740992 * * * *',
    '1/99999999999999999999 * * * *',
  ]),
  ...product(
    'cronNext',
    sources,
    zones,
    starts.map((start) => Date.parse(start)),
  ).map((input) => [...input, input.at(-1)]),
  ...runs,
  ...ZONES.map((zone) => ['cronNext', '0 0 1 1 *', zone, Date.UTC(2026, 5, 1), Date.UTC(2026, 5, 1)]),
]);
