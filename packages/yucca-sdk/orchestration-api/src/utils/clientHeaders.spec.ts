import { defaults, getAuth } from '@futo-org/backups-api-client';
import { jest } from '@jest/globals';
import packageJson from '../../package.json' with { type: 'json' };
import { applyClientHeaders, clientHeaders, resticUserAgent } from './clientHeaders.js';

const captureApiClientHeaders = async () => {
  const fetch = jest.fn((_input: unknown, _init?: RequestInit) => Promise.resolve(Response.json({})));
  await getAuth({ baseUrl: 'http://yucca.test', fetch: fetch as typeof globalThis.fetch, headers: { cookie: 'a=b' } });
  return new Headers(fetch.mock.calls[0][1]?.headers);
};

describe(applyClientHeaders.name, () => {
  const initial = defaults.headers;

  afterEach(() => {
    defaults.headers = initial;
    applyClientHeaders(undefined);
  });

  it('sends the SDK and host versions on every API client request', async () => {
    applyClientHeaders({ app: 'immich', version: '2.4.0' });

    const headers = await captureApiClientHeaders();

    expect(headers.get('x-sdk-version')).toBe(packageJson.version);
    expect(headers.get('x-host-app')).toBe('immich');
    expect(headers.get('x-host-version')).toBe('2.4.0');
    expect(headers.get('cookie')).toBe('a=b');
  });

  it('keeps the SDK version but drops the host headers once the host is cleared', async () => {
    applyClientHeaders({ app: 'immich', version: '2.4.0' });
    applyClientHeaders(undefined);

    const headers = await captureApiClientHeaders();

    expect(headers.get('x-sdk-version')).toBe(packageJson.version);
    expect(headers.has('x-host-app')).toBe(false);
    expect(headers.has('x-host-version')).toBe(false);
  });

  it('exposes the same headers for requests made outside the API client', () => {
    applyClientHeaders({ app: 'immich', version: '2.4.0' });

    expect(clientHeaders()).toEqual({
      'x-sdk-version': packageJson.version,
      'x-host-app': 'immich',
      'x-host-version': '2.4.0',
    });
  });

  it('identifies restic, the SDK and the host in the restic user agent', () => {
    applyClientHeaders({ app: 'immich', version: '2.4.0' });

    expect(resticUserAgent()).toBe(`restic futo-backups-sdk/${packageJson.version} immich/2.4.0`);
  });

  it('leaves the host out of the restic user agent when none is configured', () => {
    expect(resticUserAgent()).toBe(`restic futo-backups-sdk/${packageJson.version}`);
  });
});
