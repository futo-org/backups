import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import { exchange, withoutDate } from './exchange.mjs';
import { createApp, createWorker, LOG, prepareFiles } from './wire-app.mjs';

const QUIET_MS = 400;
const CONCURRENCY = 24;

const cases = [];
const bytes = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value));
const add = (name, request, { app = 'api', quiet = QUIET_MS } = {}) =>
  cases.push({ name, app, quiet, request: bytes(request).toString('latin1') });

const lines = (headers) => headers.map((header) => `${header}\r\n`).join('');
const send = (name, method, target, headers = [], options = {}) =>
  add(
    `${name}: ${method} ${target}`,
    `${method} ${target} HTTP/1.1\r\nHost: localhost\r\n${lines(headers)}\r\n`,
    options,
  );
const get = (target, headers, options) => send('get', 'GET', target, headers, options);
const post = (name, body, type, headers = [], { target = '/api/wire/echo', method = 'POST', ...options } = {}) => {
  const content = bytes(body);
  const typed = type === null ? headers : [`Content-Type: ${type}`, ...headers];
  const head = `${method} ${target} HTTP/1.1\r\nHost: localhost\r\n${lines([...typed, `Content-Length: ${content.length}`])}\r\n`;
  add(`${name}: ${method} ${target}`, Buffer.concat([bytes(head), content]), options);
};

const JSON_TYPE = 'application/json';
const FORM_TYPE = 'application/x-www-form-urlencoded';

const throwing = ['bad-request', 'bad-request-default', 'bad-request-empty', 'bad-request-list', 'bad-request-object'];
throwing.push('object-without-status', 'unauthorized', 'unauthorized-message', 'forbidden', 'not-found', 'conflict');
throwing.push('gone', 'payload-too-large', 'internal', 'not-implemented', 'bad-gateway', 'unavailable', 'text-body');
throwing.push('list-body', 'error', 'type-error', 'upstream', 'http-errors');
for (const name of throwing) {
  get(`/api/wire/throw/${name}`);
}
send('head', 'HEAD', '/api/wire/throw/bad-request');

const returning = ['nothing', 'null', 'text', 'empty-text', 'number', 'float', 'true', 'false', 'list', 'empty-list'];
returning.push('date', 'object', 'empty-object');
for (const name of returning) {
  get(`/api/wire/return/${name}`);
  send('head', 'HEAD', `/api/wire/return/${name}`);
  send('post', 'POST', `/api/wire/return/${name}`);
}
send('status', 'DELETE', '/api/wire/no-content');
send('status', 'DELETE', '/api/wire/no-content-value');
send('status', 'POST', '/api/wire/accepted');
for (const path of [
  'static',
  'static-failure',
  'typed',
  'typed-object',
  'typed-failure',
  'typed-failure-object',
  'status',
]) {
  get(`/api/wire/${path}`);
}
for (const path of [
  'set-cookies',
  'cookies-then-throw',
  'cookies-then-redirect',
  'buffer',
  'typed-buffer',
  'large',
  'slow',
]) {
  get(`/api/wire/${path}`);
  send('head', 'HEAD', `/api/wire/${path}`);
}

for (const target of ['/api/wire/echo', '/API/Wire/ECHO', '/api/wire/echo/', '/api/wire/echo//', '/api//wire/echo']) {
  get(target);
}
for (const target of [
  '/api/wire/echo/a/and/b',
  '/api/wire/echo/A%20b%2Fc/and/%C3%A9+x/',
  '/api/wire/echo//and/b',
  '/api/wire/echo/a/and/b/c',
  '/api/wire/echo/a/and/%FF',
  '/api/wire/echo/%zz/and/%FF',
  '/api/wire/echo/a.b;c=d,e/and/~!$&()*@:',
  '/api/wire/%65cho',
  '/api/wire/echo/literal',
]) {
  get(target);
}
send('shadow', 'PUT', '/api/wire/echo/literal');
send('shadow', 'PATCH', '/api/wire/echo/%E2%82');
send('shadow', 'GET', '/api/wire/echo/other');
send('shadow', 'GET', '/api/wire/echo/%E2%82');

for (const query of [
  '',
  'a',
  'a=',
  '=b',
  'a=1&a=2&a=3',
  'a[]=1&b[c]=2',
  'a=%FF&b=%zz&c=%',
  'a=b+c&d+e=f%2Bg',
  'a=1&&b=2&',
  'a=b=c',
  'é=ü',
  '__proto__=x&constructor=y&hasOwnProperty=z',
  '2=b&1=a',
  'a=%E2%82%AC&b=%F0%9F%98%80',
  "q=/?:@!$'()*,;",
]) {
  get(`/api/wire/echo?${query}`);
}

for (const [method, target] of [
  ['GET', '/api/nope'],
  ['GET', '/api/nope?a=b&x=y'],
  ['PUT', '/api/wire/static'],
  ['OPTIONS', '/api/wire/static'],
  ['OPTIONS', '/api/nope'],
  ['OPTIONS', '/nope'],
  ['HEAD', '/api/nope'],
  ['HEAD', '/nope'],
  ['HEAD', '/api/wire/accepted'],
  ['GET', '/api'],
  ['GET', '/api/'],
  ['GET', '/API/nope'],
  ['GET', '/apix'],
  ['GET', '/'],
  ['GET', '/nope?a=b'],
  ['GET', "/a'b&c%20d"],
  ['GET', '/%FF'],
  ['GET', '/%zz/%41'],
  ['POST', '/zzz'],
  ['GET', '/api/%zz'],
  ['GET', '/api/nope/%'],
  ['GET', '/api/nope/a%FFb/c%zz'],
  ['GET', '/api/nope/a%20b/c%zz'],
  ['PUT', '/api/wire/static/%FF'],
  ['GET', '//api/nope'],
  ['PROPFIND', '/api/nope'],
  ['GET', '/api/spec.json'],
  ['HEAD', '/api/spec.json'],
  ['GET', '/API/spec.json/'],
  ['POST', '/api/spec.json'],
]) {
  send('routing', method, target);
}

for (const id of [
  '44444444-4444-4444-8444-444444444444',
  '44444444-4444-4444-C444-444444444444',
  '44444444-4444-8444-b444-44444444444F',
  '44444444-4444-9444-8444-444444444444',
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-FFFFFFFFFFFF',
  '444444444444444484444444444444444444',
  'abc',
  '44444444-4444-4444-8444-444444444444%20',
]) {
  get(`/api/wire/uuid/${id}`);
}

for (const step of ['ok', 'pipe', 'handler']) {
  get(`/api/order/${step}`);
}
for (const reject of ['guard', 'interceptor']) {
  get(`/api/order/pipe?reject=${reject}`);
}

for (const [target, accept] of [
  ['/dashboard'],
  ['/dashboard', '*/*'],
  ['/dashboard', 'text/html'],
  ['/dashboard', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'],
  ['/dashboard', 'application/json'],
  ['/dashboard', 'text/*;q=0.5, text/html;q=0.4'],
  ['/dashboard', 'text/plain;q=0.4, text/html;q=0.6'],
  ['/dashboard', 'text/html;q=0, text/plain;q=0'],
  ['/dashboard', 'text/html;level=1'],
  ['/dashboard', 'TEXT/HTML ; Q=0.9 , */*;q=0.1'],
  ['/dashboard', 'garbage'],
  ['/dashboard', ''],
  ['https%3A%2F%2Fexample.org%2F%3Fa%3D%22%3Cb%3E%22%26c%3D%2527%20%C3%A9%25zz', 'text/html'],
  ['https%3A%2F%2Fexample.org%2F%3Fa%3D%22%3Cb%3E%22%26c%3D%2527%20%C3%A9%25zz', 'text/plain'],
]) {
  get(`/api/wire/redirect?to=${target}`, accept === undefined ? [] : [`Accept: ${accept}`]);
}
send('head', 'HEAD', '/api/wire/redirect?to=/dashboard', ['Accept: text/html']);
get('/api/wire/redirect-permanently?to=/a');
get('/api/wire/redirect');
get('/api/ORDER/ok');

const okTag = `W/"b-${createHash('sha1').update('{"ok":true}').digest('base64').slice(0, 27)}"`;
for (const headers of [
  ['If-None-Match: *'],
  [`If-None-Match: ${okTag}`],
  ['If-None-Match: "mine"'],
  ['If-None-Match: W/"mine"'],
  ['If-None-Match: "x", "mine"'],
  ['If-None-Match: "x" ,W/"mine" , "y"'],
  ['If-None-Match: mine'],
  ['If-None-Match: '],
  ['If-None-Match: *', 'Cache-Control: no-cache'],
  ['If-None-Match: *', 'Cache-Control: max-age=0,  no-cache'],
  ['If-None-Match: *', 'Cache-Control: max-age=0'],
  ['If-Modified-Since: Tue, 14 Nov 2023 22:13:20 GMT'],
  ['If-Modified-Since: Tue, 14 Nov 2023 22:13:19 GMT'],
  ['If-Modified-Since: garbage'],
  ['If-Modified-Since: Tue, 14 Nov 2023 22:13:20 GMT', 'If-Modified-Since: garbage'],
  ['If-Modified-Since: Tue, 14 Nov 2023 22:13:20 GMT', 'If-None-Match: "other"'],
]) {
  for (const path of ['conditional', 'own-tag']) {
    send(headers.join(' | '), 'GET', `/api/wire/${path}`, headers);
  }
}
for (const [method, path] of [
  ['GET', 'return/list'],
  ['HEAD', 'return/list'],
  ['POST', 'return/list'],
  ['GET', 'return/nothing'],
  ['GET', 'throw/unauthorized'],
  ['GET', 'typed'],
  ['GET', 'set-cookies'],
  ['GET', 'redirect?to=/a'],
]) {
  send('fresh', method, `/api/wire/${path}`, ['If-None-Match: *']);
}

for (const headers of [
  ['Cookie: a=b; c="d"; e=%6F'],
  ['Cookie: a=b', 'Cookie: c=d'],
  ['Cookie: a=1; a=2;c;e=%zz'],
  ['Cookie:  a = b c ;c="x y" ; e=a=b'],
  ['Cookie: A=1; a=%C3%A9; =c; c=; e="'],
  ['Cookie: a=b,c=d;\te=f'],
  ['X-Custom: a', 'x-custom: b', 'X-CUSTOM:   c  '],
  ['Accept: a/b', 'Accept: c/d'],
  ['Content-Type: a/b', 'Content-Type: c/d'],
  ...['Age', 'ETag', 'Expires', 'From', 'Last-Modified', 'Location', 'Max-Forwards', 'Referer', 'Retry-After'].map(
    (name) => [`${name}: a`, `${name}: b`],
  ),
  [Buffer.from('X-Custom: é').toString('latin1')],
]) {
  add(
    `headers ${headers.join(' | ')}`,
    Buffer.from(
      `GET /api/wire/${headers[0].startsWith('Cookie') ? 'cookies' : 'echo'} HTTP/1.1\r\nHost: a\r\n${lines(headers)}\r\n`,
      'latin1',
    ),
  );
}
get('/api/wire/ip');
get('/api/wire/ip', ['X-Forwarded-For: 1.1.1.1, 2.2.2.2']);
get('/api/wire/ip', ['X-Forwarded-For: 1.1.1.1', 'X-Forwarded-For:  3.3.3.3  ']);
get('/api/wire/ip', ['X-Forwarded-For: 1.1.1.1, ']);
get('/api/wire/ip', ['X-Forwarded-For: ']);

const jsonBodies = {
  object: '{"a":1,"b":[true,null,"é"],"2":2,"1":1}',
  array: '[1,2]',
  'empty object': '{}',
  'leading space': ' \n\t{"a":1} ',
  empty: '',
  blank: '   ',
  string: '"abc"',
  number: '12',
  null: 'null',
  truncated: '{"a":',
  unquoted: '{a:1}',
  trailing: '{"a":1}}',
  'trailing comma': '{"a":1,}',
  'bad escape': '{"a":"\\x"}',
  'control character': '{"a":"\n"}',
  'unterminated string': '{"a":"b',
  'number form': '{"a":01}',
  'long garbage': `{"a":1,"text":${'x'.repeat(80)}}`,
  brace: '}',
  html: `<html>${'a'.repeat(60)}`,
  'byte order mark': '\ufeff{"a":1}',
  proto: '{"__proto__":{"x":1},"constructor":2}',
  duplicates: '{"a":1,"b":2,"a":3}',
  'big number': '{"a":123456789012345678901234567890,"b":1e999,"c":-0}',
  astral: '{"a":"\\ud83d\\ude00\\u2028"}',
};
for (const [name, body] of Object.entries(jsonBodies)) {
  post(`json ${name}`, body, JSON_TYPE);
}
post(
  'json invalid utf-8',
  Buffer.concat([bytes('{"a":"'), Buffer.from([0xff, 0x41, 0xe2, 0x82]), bytes('"}')]),
  JSON_TYPE,
);
for (const target of ['/api/nope', '/nope', '/api/order/ok?reject=guard']) {
  post('malformed before routing', '{"a":', JSON_TYPE, [], { target });
}
post('malformed on get', '{"a', JSON_TYPE, [], { method: 'GET' });
post('json on get', '{"a":1}', JSON_TYPE, [], { method: 'GET' });

for (const type of [
  'application/json; charset=utf-8',
  'application/json;charset="UTF-8"',
  'Application/JSON ; Charset=utf8',
  'application/json; charset=latin1',
  'application/json; charset=iso-8859-1',
  'application/json; charset=',
  'application/json;',
  'application/json; x',
  'application/json, text/plain',
  'application/problem+json',
  'text/json',
  'text/plain',
  'multipart/form-data; boundary=x',
  'garbage',
  null,
]) {
  post(`type ${type}`, '{"a":"é"}', type);
}
for (const [charset, encoding] of [
  ['utf-16', 'utf16le'],
  ['utf-16le', 'utf16le'],
]) {
  post(`charset ${charset}`, Buffer.from('{"a":"é😀"}', encoding), `${JSON_TYPE}; charset=${charset}`);
  post(`charset ${charset} with mark`, Buffer.from('\ufeff{"a":"é"}', encoding), `${JSON_TYPE}; charset=${charset}`);
}
post('charset utf-16be', Buffer.from('{"a":"é😀"}', 'utf16le').swap16(), `${JSON_TYPE}; charset=utf-16be`);
post('charset utf-16 big endian', Buffer.from('{"a":"é"}', 'utf16le').swap16(), `${JSON_TYPE}; charset=utf-16`);
post(
  'charset utf-16 big endian mark',
  Buffer.from('\ufeff{"a":"é"}', 'utf16le').swap16(),
  `${JSON_TYPE}; charset=utf-16`,
);

for (const body of [
  'a=1&b=2',
  'a[b][c]=1&a[b][d]=2',
  'a[]=1&a[]=2',
  'a[1]=x&a[0]=y',
  'a=1&a=2',
  'a+b=c+d%2B',
  'a=%FF&b=%E2%82%AC',
  '',
  '=x',
  'a',
  '__proto__[x]=1',
  'a.b=1',
  `a=${'x'.repeat(300)}`,
]) {
  post(`form ${body.slice(0, 40)}`, body, FORM_TYPE);
}
for (const charset of [
  'utf_8',
  'utf-_8',
  'utf-8:2000',
  'utf-8bis',
  'UTF-16-LE',
  'latin-1',
  'us-ascii',
  'windows-1252',
  'nope',
]) {
  for (const app of ['api', 'worker']) {
    for (const [name, body] of [
      ['small', '{"a":1}'],
      ['large', '1'.repeat(102_401)],
    ]) {
      post(`${app} charset ${charset} ${name}`, body, `${JSON_TYPE}; charset=${charset}`, [], { app });
    }
  }
}
for (const type of ['application/json;\tcharset=latin1', 'application/json; charset=\tlatin1', 'application/json\t']) {
  post(`tab ${JSON.stringify(type)}`, '{"a":"é"}', type);
}
post('form latin1', Buffer.from('a=é&b=%E9', 'latin1'), `${FORM_TYPE}; charset=iso-8859-1`);
post('form other charset', 'a=1', `${FORM_TYPE}; charset=utf-16`);
post('form too many parameters', 'a=1&'.repeat(1001), FORM_TYPE);
post('form exactly 1000 parameters', 'a=1&'.repeat(999) + 'a=1', FORM_TYPE);
post('form too deep', `a${'[b]'.repeat(40)}=1`, FORM_TYPE);

for (const [name, open, close] of [
  ['arrays', '[', ']'],
  ['objects', '{"a":', '}'],
  ['pairs', '[{"a":', '}]'],
]) {
  const nested = (levels) => `${open.repeat(levels)}1${close.repeat(levels)}`;
  const containers = name === 'pairs' ? 2 : 1;
  for (const levels of [1100, 4500 / containers, 5500 / containers, 12_000 / containers]) {
    post(`${levels} nested ${name}`, nested(levels), JSON_TYPE);
    post(`${levels} nested ${name}`, nested(levels), JSON_TYPE, [], { target: '/api/wire/echo-body' });
  }
}
post('deepest arrays', '['.repeat(51_200) + ']'.repeat(51_200), JSON_TYPE, [], { target: '/api/wire/echo-body' });
post('deepest unclosed', '['.repeat(102_400), JSON_TYPE);

const sized = (size) => `{"a":"${'x'.repeat(size - 8)}"}`;
for (const size of [102_399, 102_400, 102_401, 300_000]) {
  post(`size ${size}`, sized(size), JSON_TYPE);
  post(`gzip size ${size}`, gzipSync(sized(size)), JSON_TYPE, ['Content-Encoding: gzip']);
}
post('text too large', 'x'.repeat(200_000), 'text/plain');
post('form too large', `a=${'x'.repeat(102_399)}`, FORM_TYPE);
post('brotli too large', brotliCompressSync(sized(300_000)), JSON_TYPE, ['Content-Encoding: br']);

const overwrite = (buffer, start, end = 0) => buffer.fill(1, buffer.length + start, buffer.length + end);
const small = '{"a":"é"}';
for (const [name, body, encoding] of [
  ['gzip', gzipSync(small), 'gzip'],
  ['gzip upper case', gzipSync(small), 'GZIP'],
  ['gzip empty', gzipSync(''), 'gzip'],
  ['gzip no input', '', 'gzip'],
  ['gzip not compressed', small, 'gzip'],
  ['gzip truncated', gzipSync(small).subarray(0, 20), 'gzip'],
  ['gzip cut trailer', gzipSync(small).subarray(0, -4), 'gzip'],
  ['gzip wrong checksum', overwrite(gzipSync(small), -8, -4), 'gzip'],
  ['gzip wrong length', overwrite(gzipSync(small), -4), 'gzip'],
  ['gzip two members', Buffer.concat([gzipSync('{"a":'), gzipSync('1}')]), 'gzip'],
  ['gzip zero padding', Buffer.concat([gzipSync(small), Buffer.alloc(9)]), 'gzip'],
  ['gzip trailing garbage', Buffer.concat([gzipSync(small), bytes('garbage')]), 'gzip'],
  ['deflate', deflateSync(small), 'deflate'],
  ['deflate raw', deflateRawSync(small), 'deflate'],
  ['deflate garbage', 'zzzzzzzz', 'deflate'],
  ['deflate truncated', deflateSync(small).subarray(0, 8), 'deflate'],
  ['deflate wrong checksum', overwrite(deflateSync(small), -4), 'deflate'],
  ['deflate trailing garbage', Buffer.concat([deflateSync(small), bytes('garbage')]), 'deflate'],
  ['deflate invalid block', Buffer.from([0x78, 0x9c, 0x07, 0, 0, 0]), 'deflate'],
  ['deflate invalid distance', Buffer.from([0x78, 0x9c, 0x63, 0, 0x42, 0, 0]), 'deflate'],
  ['brotli', brotliCompressSync(small), 'br'],
  ['brotli truncated', brotliCompressSync(small).subarray(0, 5), 'br'],
  ['brotli garbage', 'zzzzzzzzzzzzz', 'br'],
  ['brotli trailing garbage', Buffer.concat([brotliCompressSync(small), bytes('garbage')]), 'br'],
  ['identity', small, 'identity'],
  ['empty', small, ''],
  ['unknown', small, 'zz'],
  ['two', small, 'gzip, br'],
]) {
  post(`encoding ${name}`, body, JSON_TYPE, [`Content-Encoding: ${encoding}`]);
}

const chunked = (parts, headers = []) =>
  `POST /api/wire/echo HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n${lines(headers)}\r\n` +
  parts.map((part) => `${Buffer.byteLength(part).toString(16)}\r\n${part}\r\n`).join('') +
  '0\r\n\r\n';
add('chunked', chunked(['{"a"', ':1', '}']));
add('chunked empty', chunked([]));
add('chunked too large', chunked([sized(102_401)]));
add('chunked invalid size', chunked(['{"a":1}']).replace('\r\n7\r\n', '\r\nzz\r\n'));
add('chunked on get', chunked(['{"a":1}']).replace('POST', 'GET'));

const plain = (path, headers = []) => `GET ${path} HTTP/1.1\r\nHost: a\r\n${lines(headers)}\r\n`;
add('pipelined', plain('/api/wire/return/list') + plain('/api/wire/slow') + plain('/api/wire/return/number'));
add(
  'pipelined after an unread body',
  `POST /api/wire/echo HTTP/1.1\r\nHost: a\r\nContent-Type: text/plain\r\nContent-Length: 5\r\n\r\nabcde${plain('/api/wire/return/number')}`,
);
add('connection close', plain('/api/wire/return/list', ['Connection: close']));
add(
  'connection close then more',
  plain('/api/wire/return/list', ['Connection: close']) + plain('/api/wire/return/list'),
);
add('http 1.0', 'GET /api/wire/return/list HTTP/1.0\r\n\r\n');
add('http 1.0 keep-alive', 'GET /api/wire/return/list HTTP/1.0\r\nConnection: keep-alive\r\n\r\n');
add('missing host', 'GET /api/wire/return/list HTTP/1.1\r\n\r\n');
add('unknown method', 'FOO /api/wire/return/list HTTP/1.1\r\nHost: a\r\n\r\n');
add('garbage', 'garbage\r\n\r\n');
add('absolute target', 'GET http://h/api/wire/return/list?x=1 HTTP/1.1\r\nHost: a\r\n\r\n');
add('absolute target not found', 'GET http://h:1/api/nope?x=1 HTTP/1.1\r\nHost: a\r\n\r\n');
add('large headers', plain('/api/wire/return/list', [`X-A: ${'a'.repeat(17_000)}`]));
add('headers below the limit', plain('/api/wire/return/list', [`X-A: ${'a'.repeat(15_000)}`]));
post('expect continue', '{"a":1}', JSON_TYPE, ['Expect: 100-continue']);
post('expect continue unread', 'abc', 'text/plain', ['Expect: 100-continue']);
post('expect other', '{"a":1}', JSON_TYPE, ['Expect: foo']);
add('expect other, chunked, then more', chunked(['{"a":1}'], ['Expect: foo']) + plain('/api/wire/return/list'));
add('too large then more', chunked([sized(102_401)]) + plain('/api/wire/return/list'));

for (const path of [
  'sse',
  'sse-fields',
  'sse-empty',
  'sse-silent',
  'sse-fails',
  'sse-throws',
  'sse-fails-later',
  'sse-cookie',
]) {
  get(`/api/wire/${path}`);
  send('head', 'HEAD', `/api/wire/${path}`);
}

const logTag = `W/"${LOG.length.toString(16)}-${(1_700_000_000_124).toString(16)}"`;
for (const path of ['log', 'empty', 'unicode', 'missing', 'directory']) {
  get(`/api/wire/download/${path}`);
  send('head', 'HEAD', `/api/wire/download/${path}`);
}
for (const headers of [
  ['Range: bytes=0-9'],
  ['Range: bytes=5-'],
  ['Range: bytes=-7'],
  ['Range: bytes=-999999'],
  ['Range: bytes=999999-'],
  ['Range: bytes=9-3'],
  ['Range: bytes=0-4,5-9'],
  ['Range: bytes=5-9,0-4'],
  ['Range: bytes=0-4,10-14'],
  ['Range: bytes=0-4,999999-'],
  ['Range:   bytes=0-0'],
  ['Range: items=0-4'],
  ['Range: bytes=a-b'],
  ['Range: bytes= 1 - 3 '],
  ['Range: bytes=0-999999'],
  ['Range: bytes='],
  ['Range: bytes=0-9', `If-Range: ${logTag}`],
  ['Range: bytes=0-9', 'If-Range: "other"'],
  ['Range: bytes=0-9', 'If-Range: Tue, 14 Nov 2023 22:13:20 GMT'],
  ['Range: bytes=0-9', 'If-Range: Tue, 14 Nov 2023 22:13:19 GMT'],
  ['Range: bytes=0-9', 'If-Range: garbage'],
  [`If-None-Match: ${logTag}`],
  ['If-None-Match: *', 'Range: bytes=0-9'],
  ['If-None-Match: "other"'],
  ['If-Modified-Since: Tue, 14 Nov 2023 22:13:20 GMT'],
  ['If-Modified-Since: Tue, 14 Nov 2023 22:13:19 GMT'],
  ['If-Match: *'],
  [`If-Match: ${logTag}`],
  ['If-Match: "other", "x"'],
  ['If-Unmodified-Since: Tue, 14 Nov 2023 22:13:19 GMT'],
  ['If-Unmodified-Since: Tue, 14 Nov 2023 22:13:20 GMT'],
  ['If-Unmodified-Since: garbage'],
  ['If-Unmodified-Since: Tue, 14 Nov 2023 22:13:19 GMT', 'If-Unmodified-Since: garbage'],
]) {
  send(headers.join(' | '), 'GET', '/api/wire/download/log', headers);
}
send('head', 'HEAD', '/api/wire/download/log', ['Range: bytes=0-9']);
get('/api/wire/download/empty', ['Range: bytes=0-9']);

for (const [method, target] of [
  ['GET', '/'],
  ['GET', '/x?y'],
  ['HEAD', '/x'],
  ['OPTIONS', '/x'],
  ['GET', '/a/%FF'],
]) {
  send('worker', method, target, [], { app: 'worker' });
}
post('worker malformed', '{', JSON_TYPE, [], { app: 'worker', target: '/x' });

const output = process.argv[2] ?? join(import.meta.dirname, '../fixtures/wire.jsonl.gz');
const directory = mkdtempSync(join(tmpdir(), 'wire-'));
prepareFiles(directory);
const ports = {};
for (const [name, app] of Object.entries({ api: await createApp(directory), worker: await createWorker() })) {
  await app.listen(0);
  ports[name] = app.getHttpServer().address().port;
}

const results = [];
const pending = cases.entries();
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (const [index, wire] of pending) {
      results[index] = { ...wire, ...(await exchange(ports[wire.app], wire)) };
    }
  }),
);
const fixture = results
  .map((result) => JSON.stringify({ ...result, response: withoutDate(result.response) }))
  .join('\n');
writeFileSync(output, gzipSync(fixture, { level: 9 }));
rmSync(directory, { recursive: true });
console.log(`${results.length} exchanges`);
process.exit(0);
