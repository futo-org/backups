import { defaults, getAuth } from '@futo-org/backups-api-client';
import { jest } from '@jest/globals';
import { applyHostHeaders } from './hostHeaders.js';

const captureHeaders = async () => {
  const fetch = jest.fn((_input: unknown, _init?: RequestInit) => Promise.resolve(Response.json({})));
  await getAuth({ baseUrl: 'http://yucca.test', fetch: fetch as typeof globalThis.fetch, headers: { cookie: 'a=b' } });
  return new Headers(fetch.mock.calls[0][1]?.headers);
};

describe(applyHostHeaders.name, () => {
  const initial = defaults.headers;

  afterEach(() => {
    defaults.headers = initial;
  });

  it('sends the host app and version on every API client request', async () => {
    applyHostHeaders({ app: 'immich', version: '2.4.0' });

    const headers = await captureHeaders();

    expect(headers.get('x-host-app')).toBe('immich');
    expect(headers.get('x-host-version')).toBe('2.4.0');
    expect(headers.get('cookie')).toBe('a=b');
  });

  it('omits the host headers once the host is cleared', async () => {
    applyHostHeaders({ app: 'immich', version: '2.4.0' });
    applyHostHeaders(undefined);

    const headers = await captureHeaders();

    expect(headers.has('x-host-app')).toBe(false);
    expect(headers.has('x-host-version')).toBe(false);
  });
});
