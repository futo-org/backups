import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { gzipSync } from 'node:zlib';
import { openTwins } from '../../js/http.mjs';

const json = { 'content-type': 'application/json' };
const form = { 'content-type': 'application/x-www-form-urlencoded' };
const post = (headers, body) => ({ path: '/api/nothing', method: 'POST', headers, body });
const large = JSON.stringify('x'.repeat(110_000));

const REQUESTS = [
  [404, { path: '/' }],
  [404, { path: '/nothing', method: 'POST', body: { a: 1 } }],
  [404, { path: '/api' }],
  [404, { path: '/api/nothing' }],
  [404, { path: '/api/nothing', method: 'PROPFIND' }],
  [400, { path: '/api/%zz' }],
  [404, { path: '/%zz' }],
  [404, { path: '/api/nothing', headers: { 'x-request-id': 'given', 'x-host-version': '2' } }],
  [200, { path: '/doc' }],
  [200, { path: '/doc', method: 'OPTIONS' }],
  [404, { path: '/doc/swagger-ui.css', method: 'OPTIONS' }],
  [404, { path: '/api/sessions', method: 'OPTIONS' }],
];

const BODIES = [
  ['nothing', 404, post(json, '[]')],
  ['invalid JSON', 400, post(json, '{"a"')],
  ['a body that is too large', 413, post(json, large)],
  ['a chunked body that is too large', 413, post({ ...json, 'transfer-encoding': 'chunked' }, large)],
  ['a compressed body that is too large', 413, post({ ...json, 'content-encoding': 'gzip' }, gzipSync(large))],
  ['a body that is not gzip', 400, post({ ...json, 'content-encoding': 'gzip' }, '{}')],
  ['a cut off gzip body', 400, post({ ...json, 'content-encoding': 'gzip' }, gzipSync('{}').subarray(0, 12))],
  ['a body that is not deflate', 400, post({ ...json, 'content-encoding': 'deflate' }, '{}')],
  ['a body that is not Brotli', 400, post({ ...json, 'content-encoding': 'br' }, Buffer.from([255, 255, 255, 255]))],
  ['an unknown encoding', 415, post({ ...json, 'content-encoding': 'compress' }, '{}')],
  ['an unknown charset', 415, post({ 'content-type': 'application/json; charset=latin1' }, '{}')],
  ['too many parameters', 413, post(form, 'a&'.repeat(1001))],
];

describe.each(['api', 'admin'])('the %s role', (role) => {
  let twins;

  beforeAll(async () => {
    twins = await openTwins(role);
  });

  afterAll(() => twins?.close());

  it.each(REQUESTS)('answers %i to %j', async (status, request) => {
    const answer = await twins.compare(request);
    expect(answer.status).toBe(status);
  });

  it.each(BODIES)('answers %s', async (_name, status, request) => {
    const answer = await twins.compare(request);
    expect(answer.status).toBe(status);
  });

  /** The answers are not compared, because the port gives the files of the Swagger UI a fixed date. */
  it.each([
    [412, { 'if-match': '"other"' }],
    [416, { range: 'bytes=5-1' }],
  ])('logs a refused file with %i', async (status, headers) => {
    const files = twins.roles.map(({ port }) => fetch(`http://127.0.0.1:${port}/doc/swagger-ui.css`, { headers }));
    expect((await Promise.all(files)).map((file) => file.status)).toEqual([status, status]);
    const { logs } = await twins.expectSameEffects();
    expect(logs.join('')).toContain('ExpressAdapter');
  });
});

describe('the worker role', () => {
  let twins;

  beforeAll(async () => {
    twins = await openTwins('worker');
  });

  afterAll(() => twins?.close());

  it.each(['/', '/api/nothing', '/doc', '/%zz', '/a/%zz', '/a/%FF', '/%FF', '/a%zz', '/%zz/a'])(
    'answers %s',
    async (path) => {
      await twins.compare({ path });
    },
  );

  it.each(BODIES)('answers %s', async (_name, status, request) => {
    const answer = await twins.compare(request);
    expect(answer.status).toBe(status);
  });
});
