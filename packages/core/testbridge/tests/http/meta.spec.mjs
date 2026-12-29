import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { openTwins } from '../../js/http.mjs';

const REQUESTS = [
  { path: '/api/meta' },
  { path: '/api/meta/' },
  { path: '/API/Meta?x=1' },
  { path: '/api/meta', method: 'HEAD' },
  { path: '/api/meta', method: 'OPTIONS' },
  { path: '/api/meta', method: 'POST', body: { a: 1 } },
  { path: '/api/meta', headers: { cookie: 'yucca-access-token=unknown', 'x-request-id': 'one', 'x-sdk-version': '2' } },
  { path: '/api/meta', headers: { 'if-none-match': '*' } },
  { path: '/api/meta', headers: { accept: 'text/html', origin: 'http://elsewhere.test' } },
  { path: '/api/meta', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":' },
];

describe('the meta controller', () => {
  let twins;

  beforeAll(async () => {
    twins = await openTwins('api', { env: { BILLING_MINIMUM_CHARGE: '5' } });
  });

  afterAll(() => twins?.close());

  it.each(REQUESTS)('answers $method $path $headers', async (request) => {
    await twins.compare(request);
  });

  it('answers a cached response', async () => {
    const { responses } = await twins.compare({ path: '/api/meta' });
    const { rawHeaders } = responses[0];
    const etag = rawHeaders[rawHeaders.indexOf('ETag') + 1];
    const { status, body } = await twins.compare({ path: '/api/meta', headers: { 'if-none-match': etag } });
    expect([status, body]).toEqual([304, '']);
  });
});
