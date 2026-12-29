// node tests/oracle/generate-swagger.mjs [<cases> <seed> <yaml output>]
// Records what SwaggerModule.setup answers, and js-yaml's text for generated values. The committed fixtures are
// `600 1`; longer runs are replayed with YAML_CASES=<file> cargo test.
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { importFrom, requireFrom, roots } from './apps.mjs';
import { exchange, withoutDate } from './exchange.mjs';
import { random } from './inputs.mjs';
import { directory, MODIFIED } from './pack-swagger-ui.mjs';

const fixtures = join(import.meta.dirname, '../fixtures');
const [count = '600', seed = '1', output = join(fixtures, 'yaml.jsonl.gz')] = process.argv.slice(2);
const save = (file, lines) =>
  writeFileSync(file, gzipSync(lines.map((line) => JSON.stringify(line)).join('\n'), { level: 9 }));

const { NestFactory } = await importFrom(roots.yucca, '@nestjs/core');
const { SwaggerModule } = await importFrom(roots.yucca, '@nestjs/swagger');
const document = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../../yucca-api-client/openapi-specs.json'), 'utf8'),
);

const copy = mkdtempSync(join(tmpdir(), 'swagger-ui-'));
cpSync(directory, copy, { recursive: true, dereference: true });
for (const name of readdirSync(copy)) {
  utimesSync(join(copy, name), MODIFIED / 1000, MODIFIED / 1000);
}

class SwaggerAppModule {}
const nest = await importFrom(roots.yucca, '@nestjs/common');
nest.Module({})(SwaggerAppModule);
const app = await NestFactory.create(SwaggerAppModule, { logger: false });
app.setGlobalPrefix('/api');
SwaggerModule.setup('doc', app, document, {
  swaggerOptions: { persistAuthorization: true },
  jsonDocumentUrl: '/api/spec.json',
  yamlDocumentUrl: '/api/spec.yaml',
  customSiteTitle: 'yucca <API> $& Documentation',
  customSwaggerUiPath: copy,
});
await app.listen(0, '127.0.0.1');

const size = readFileSync(join(directory, 'swagger-ui.css')).length;
const etag = `W/"${size.toString(16)}-${MODIFIED.toString(16)}"`;
const date = new Date(MODIFIED).toUTCString();
const later = new Date(MODIFIED + 1000).toUTCString();
const earlier = new Date(MODIFIED - 1000).toUTCString();
const css = '/doc/swagger-ui.css';
const cases = readdirSync(directory).map((name) => ['GET', `/doc/${name}`]);
for (const target of [
  '/doc',
  '/doc/',
  '/doc//',
  '/doc?a=/',
  '/doc/?a',
  '/DOC',
  '/Doc/Index.html',
  '/doc/index.html/',
  '/doc/LICENSE/',
  '/doc//LICENSE',
  '/doc//swagger-ui.css',
  '/doc/%73wagger-ui.css',
  '/doc/./swagger-ui.css',
  '/doc/x/../swagger-ui.css',
  '/doc/../doc/swagger-ui.css',
  '/doc/swagger-ui.css/',
  '/doc/%zz',
  '/doc/%00',
  '/doc/..%2f..%2fpackage.json',
  '/doc/x',
  '/doc/doc',
  '/doc/doc/swagger-ui-init.js',
  '/doc/doc/swagger-ui.css',
  '/doc/swagger-ui-init.js/',
  '/doc-json',
  '/doc-yaml',
  '/api/spec.json',
  '/api/spec.json/',
  '/api/Spec.YAML',
  '/api/spec',
  '/api/doc',
  '/docs',
  '/doc/swagger-ui.css?v=1',
]) {
  cases.push(['GET', target], ['HEAD', target]);
}
cases.push(['POST', '/doc'], ['POST', css], ['OPTIONS', css], ['DELETE', '/api/spec.yaml'], ['HEAD', css]);
const documented = [
  '/doc',
  '/DOC/',
  '/doc//',
  '/doc/index.html/',
  '/doc/LICENSE',
  '/doc/doc/swagger-ui-init.js',
  '/api/spec.json',
];
cases.push(...documented.map((path) => ['OPTIONS', path]));
for (const headers of [
  [`If-None-Match: ${etag}`],
  [`If-None-Match: ${etag.slice(2)}`],
  ['If-None-Match: "x"'],
  ['If-None-Match: *'],
  [`If-None-Match: ${etag}`, 'Cache-Control: no-cache'],
  [`If-Modified-Since: ${date}`],
  [`If-Modified-Since: ${earlier}`],
  [`If-Match: ${etag}`],
  ['If-Match: "x"'],
  [`If-Unmodified-Since: ${earlier}`],
  [`If-Unmodified-Since: ${later}`],
  ['Range: bytes=0-9'],
  ['Range: bytes=-5'],
  [`Range: bytes=${size}-`],
  ['Range: bytes=5-2'],
  ['Range: bytes=0-1,4-5'],
  ['Range: bytes=0-3,2-9'],
  ['Range: lines=1-2'],
  ['Range: bytes=0-9', `If-Range: ${etag}`],
  ['Range: bytes=0-9', 'If-Range: "x"'],
  ['Range: bytes=0-9', `If-Range: ${earlier}`],
  ['Range: bytes=0-9', `If-Range: ${date}`],
]) {
  cases.push(
    ['GET', css, headers],
    ['HEAD', css, headers],
    ['GET', '/doc', headers],
    ['GET', '/api/spec.yaml', headers],
  );
}

const served = [];
for (const [method, target, headers = []] of cases) {
  const lines = headers.map((header) => `${header}\r\n`).join('');
  const request = `${method} ${target} HTTP/1.1\r\nHost: localhost\r\n${lines}Connection: close\r\n\r\n`;
  const { response } = await exchange(app.getHttpServer().address().port, { request, quiet: 2000 });
  const end = response.indexOf('\r\n\r\n') + 4;
  const body = Buffer.from(response.slice(end), 'latin1');
  const digest = createHash('sha256').update(body).digest('hex');
  served.push({ request, head: withoutDate(response.slice(0, end)), size: body.length, digest });
}
save(join(fixtures, 'swagger.jsonl.gz'), served);
await app.close();
rmSync(copy, { recursive: true });

const yaml = createRequire(requireFrom(roots.yucca).resolve('@nestjs/swagger'))('js-yaml');
const { chance, below, pick } = random(Number(seed));
const PIECES = [
  ' ',
  ' ',
  ' ',
  '  ',
  '\n',
  '\n\n',
  '\t',
  '\r',
  ':',
  ': ',
  '#',
  ' #',
  '-',
  '- ',
  '?',
  ',',
  '[',
  ']',
  '{',
  '}',
  '&',
  '*',
  '!',
  '|',
  '>',
  "'",
  '"',
  '%',
  '@',
  '`',
  '=',
  '<<',
  '~',
  '\\',
  '.',
  '_',
  '+',
  'e',
  'E',
  '0',
  '1',
  '7',
  '9',
  '0x',
  '0o',
  '0b',
  '1e5',
  'a',
  'word',
  'a longer word',
  'é',
  '漢字',
  '😀',
  '\u0000',
  '\u0007',
  '\u001b',
  '\u007f',
  '\u0085',
  '\u00a0',
  '\u2028',
  '\ufeff',
  '\uffff',
  'lorem ipsum dolor sit amet',
  'https://example.com/a?b=c#d',
  'null',
  'yes',
  'No',
  'true',
  '12:30',
  '2026-01-02',
  'T03:04:05Z',
  '---',
  '...',
];
const WHOLE = [
  '',
  '~',
  'null',
  'Null',
  'nULL',
  'y',
  'Y',
  'n',
  'on',
  'OFF',
  'TRUE',
  'tRUE',
  '<<',
  '=',
  '0',
  '-0',
  '+1',
  '00',
  '08',
  '0777',
  '0_7',
  '1_000',
  '0b01',
  '0b_',
  '0b2',
  '0o17',
  '-0o7',
  '0x1F',
  '0x_',
  '0xg',
  '12:30',
  '12:60',
  '1:2:3',
  '1:30.5',
  '1.',
  '.5',
  '.',
  '._',
  '-.5',
  '1.5e3',
  '1.5e+3',
  '1e3',
  '1e+3',
  '1e999',
  '.inf',
  '-.INF',
  '.nan',
  '-.nan',
  '+.Inf',
  '2026-01-02',
  '2026-02-29',
  '2024-02-29',
  '2026-1-2',
  '2026-01-02T03:04:05Z',
  '2026-1-2 3:04:05',
  '2026-01-02T24:04:05Z',
  '2026-01-02t03:04:05.123 +05:30',
  '2026-01-02T03:04:05+24:00',
  '1900-02-29',
  '0000-01-01',
  '9'.repeat(400),
  `0x${'f'.repeat(300)}`,
  '---',
  '--- a',
  '...',
  '-',
  '- a',
  '-a',
  '?',
  '? a',
  '?a',
  ':',
  ':a',
  ': a',
  'a:',
  'a: b',
  'a:b',
  'a #b',
  'a#b',
  '#a',
  'a\n',
  'a\n\n',
  '\na',
  '\n',
  '\n\n',
  ' a',
  'a ',
  ' a\nb',
  'a \nb',
  'a\n b',
  'a\n\tb',
  'a\n\n\nb\n',
  `${'word '.repeat(30)}`,
  `${'word '.repeat(30)}end`,
  `${'word '.repeat(30)}\n  indented ${'word '.repeat(30)}\nlast`,
  'x'.repeat(200),
  `${'x'.repeat(100)} ${'y'.repeat(100)}`,
  ` ${'word '.repeat(30)}end`,
  `${'😀 '.repeat(45)}end`,
  `${'word  '.repeat(20)}end`,
  'k'.repeat(1024),
  'k'.repeat(1025),
  `${'k'.repeat(1022)}: `,
];
const list = (length, make) => Array.from({ length }, make);
const text = () => (chance(0.4) ? pick(WHOLE) : list(below(9) + 1, () => pick(PIECES)).join(chance(0.2) ? ' ' : ''));
const NUMBERS = [
  0, 1, -1, 1.5, -0.25, 1e21, 1.5e21, 1e-7, 1.25e-7, 1e300, 123456789012345680000, 9007199254740993, 3.14e-10,
];
const value = (depth) => {
  const kind = below(10);
  if (depth > 0 && kind < 3) {
    return Object.fromEntries(list(below(4), () => [text(), value(depth - 1)]));
  }
  if (depth > 0 && kind < 5) {
    return list(below(4), () => value(depth - 1));
  }
  return kind < 9 ? text() : pick([null, true, false, ...NUMBERS]);
};
const dump = (input) => [JSON.stringify(input), yaml.dump(input, { skipInvalid: true, noRefs: true })];
const dumps = [...WHOLE, ...NUMBERS, ...PIECES, [], {}, [[]], [{}], { a: [] }, [[1, [2]], { b: { c: 1 } }]].map(
  (input) => dump(input),
);
dumps.push(...WHOLE.map((input) => dump({ [input]: input, list: [input, { [input]: [input] }] })));
for (let index = 0; index < Number(count); index++) {
  dumps.push(dump(value(5)));
}
save(output, dumps);
console.log(`${served.length} exchanges, ${dumps.length} dumps`);
