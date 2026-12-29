import { jest } from '@jest/globals';
import { apiEnv as originalEnv } from '@oracle/env.api.ts';
import { ApiTokenCacheRepository as OriginalCache } from '@oracle/repositories/apiTokenCache.repository.ts';
import { ClerkRepository as OriginalClerk } from '@oracle/repositories/clerk.repository.ts';
import { Duration } from 'luxon';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { apiEnv } from 'src/env.api.js';
import { ApiTokenCacheRepository } from 'src/repositories/apiTokenCache.repository.js';
import { ClerkRepository } from 'src/repositories/clerk.repository.js';
import { randomSource } from '../../js/random.mjs';

const settle = async (work) => {
  try {
    return { value: await work() };
  } catch (error) {
    return { error: [error.constructor.name, error.name, error.message] };
  }
};

const user = (id, external_id = null) => ({ id, external_id });
const pageOf = (length) => Array.from({ length }, (_, index) => user(`user_${index}`, index % 2 ? `${index}` : null));
const json = (body, status = 200) => [status, {}, JSON.stringify(body)];
const limited = (...values) => [429, { 'retry-after': values }, 'slow down'];
const damagedLimit = [429, { 'content-encoding': 'gzip', 'retry-after': '0.001' }, 'not gzip'];

const ANSWERS = [
  json(user('user_1', 'sub-1')),
  json({ ...user('user_1'), extra: { ignored: true } }, 201),
  json({ id: 'user_1' }),
  json({ id: 1, external_id: 2 }),
  json([user('user_1', 'sub-1'), user('user_2')]),
  json([user('user_1'), { id: null }, 'text']),
  json([]),
  json(null),
  json({ object: 'user', deleted: true }),
  json({ errors: [{ message: 'taken' }] }, 422),
  [404, {}, '{"errors":[]}'],
  [404, {}, ''],
  [404, { 'content-encoding': 'gzip' }, 'not gzip'],
  [500, {}, 'не работает \u{1F600}'],
  [400, {}, Buffer.from('ff61c328', 'hex')],
  [200, {}, ''],
  [200, {}, 'text'],
  [200, {}, '\uFEFF{"id":"user_1","external_id":null}'],
  [204, {}, ''],
  [302, { location: '/v1/users/moved' }, ''],
  limited('0.001'),
  limited(' 0.002 '),
  limited('-5'),
  limited('Infinity'),
];

const IDS = ['user_1', '', 'a/b?c=d#e', '../users', 'é \u{1F600}', "!'()*~", '%2F'];

const PASSWORD = { password_digest: '$2b$10$hash', password_hasher: 'bcrypt', skip_password_checks: true };

const CALLS = {
  listUsers: () => [],
  createUser: ({ pick }) => [
    {
      external_id: pick(['sub-1', '']),
      email_address: [pick(['ada@futo.org', 'é"\\'])],
      email_address_identification_status: [pick(['verified', 'reserved'])],
      first_name: pick(['Ada', undefined]),
      last_name: pick(['Lovelace', '', undefined]),
      ...pick([PASSWORD, { skip_password_requirement: true }]),
      skip_legal_checks: true,
      totp_secret: pick(['secret', undefined]),
    },
  ],
  updatePassword: ({ pick }) => [pick(IDS), PASSWORD],
  deleteUser: ({ pick }) => [pick(IDS)],
};

const captureServer = async () => {
  const capture = { requests: [], answers: [] };
  const server = createServer(async (request, response) => {
    const chunks = await Array.fromAsync(request);
    const { method, url, rawHeaders } = request;
    capture.requests.push([method, url, rawHeaders, Buffer.concat(chunks).toString()]);
    const [status, headers, body] = capture.answers.shift() ?? json({ errors: [] }, 503);
    response.writeHead(status, headers).end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  return { capture, url, close: () => server.close() };
};

describe('ClerkRepository', () => {
  let server;

  beforeAll(async () => {
    server = await captureServer();
  });
  afterAll(() => server.close());

  const observe = async (Repository, { secretKey, method, parameters, answers }) => {
    server.capture.requests = [];
    server.capture.answers = [...answers];
    const outcome = await settle(() => new Repository(secretKey, server.url)[method](...parameters));
    return { outcome, requests: server.capture.requests };
  };

  const compare = async (scenario) => {
    const expected = await observe(OriginalClerk, scenario);
    expect(expected.requests).not.toEqual([]);
    expect(await observe(ClerkRepository, scenario)).toStrictEqual(expected);
    return expected;
  };

  it.each(Object.keys(CALLS))('%s sends the requests of the original and reads every answer alike', async (method) => {
    expect(ClerkRepository).not.toBe(OriginalClerk);
    for (const [seed, answer] of ANSWERS.entries()) {
      const random = randomSource(seed);
      await compare({ secretKey: 'sk_test', method, parameters: CALLS[method](random), answers: [answer] });
    }
  });

  it('matches the original for random scenarios', async () => {
    for (let seed = 0; seed < 400; seed++) {
      const random = randomSource(seed);
      const { pick } = random;
      const method = pick(Object.keys(CALLS));
      await compare({
        secretKey: pick(['sk_test', '', undefined]),
        method,
        parameters: CALLS[method](random),
        answers: [...random.list(5, () => limited('0.001')), pick(ANSWERS)],
      });
    }
  });

  it.each([[[500, 500, 3]], [[500, 0]], [[499]], [[500, 501, 1]]])('lists pages of %j users', async (lengths) => {
    const answers = lengths.map((length) => json(pageOf(length)));
    const { requests } = await compare({ secretKey: 'sk_test', method: 'listUsers', parameters: [], answers });
    expect(requests.map(([, url]) => url)).toEqual(
      lengths.map((_, page) => `/v1/users?limit=500&offset=${page * 500}`),
    );
  });

  it('gives up after five attempts', async () => {
    const answers = Array.from({ length: 6 }, () => limited('0.001'));
    const { requests } = await compare({ secretKey: 'sk_test', method: 'deleteUser', parameters: ['user_1'], answers });
    expect(requests).toHaveLength(5);
  });

  it('reads the body of the last refusal only', async () => {
    for (const refusals of [1, 4, 5]) {
      const answers = [...Array.from({ length: refusals }, () => damagedLimit), json(user('user_1'))];
      const { outcome } = await compare({
        secretKey: 'sk_test',
        method: 'updatePassword',
        parameters: ['user_1', PASSWORD],
        answers,
      });
      expect(outcome.error).toEqual(refusals < 5 ? undefined : ['TypeError', 'TypeError', 'terminated']);
    }
  });

  it('is configured with the keys of the original', () => {
    for (const parameters of [[], [undefined], [''], ['sk_test'], ['sk_test', 'http://localhost']]) {
      const expected = new OriginalClerk(...parameters).isConfigured();
      expect(new ClerkRepository(...parameters).isConfigured()).toBe(expected);
    }
  });

  it('calls the same service by default', async () => {
    const called = async (Repository) => {
      const fetching = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]'));
      await new Repository('sk_test').listUsers();
      const urls = fetching.mock.calls.map(([url]) => `${url}`);
      fetching.mockRestore();
      return urls;
    };
    const expected = await called(OriginalClerk);
    expect(expected).toEqual(['https://api.clerk.com/v1/users?limit=500&offset=0']);
    expect(await called(ClerkRepository)).toEqual(expected);
  });
});

describe('ApiTokenCacheRepository', () => {
  const START = Date.UTC(2026, 0, 2);
  const configured = apiEnv.API_TOKEN_CACHE_TTL;
  let elapsed;

  beforeEach(() => {
    elapsed = 1000.25;
    jest.useFakeTimers({ now: START, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    jest.spyOn(performance, 'now').mockImplementation(() => elapsed);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    setTtl(configured);
  });

  const setTtl = (ttl) => {
    apiEnv.API_TOKEN_CACHE_TTL = ttl;
    originalEnv.API_TOKEN_CACHE_TTL = ttl;
  };
  // lru-cache reads the time again when a timer of a millisecond has fired.
  const pass = (milliseconds) => {
    elapsed += milliseconds;
    jest.setSystemTime(Date.now() + Math.trunc(milliseconds));
    jest.runOnlyPendingTimers();
  };
  const caches = (ttl) => {
    setTtl(Duration.fromMillis(ttl));
    return [new OriginalCache(), new ApiTokenCacheRepository()];
  };
  const token = (id, expiresAt = null) => ({
    id,
    auth: { id: 'u1', name: 'Ada', email: 'ada@futo.org', features: {}, apiTokenId: id, scopes: ['billing:read'] },
    expiresAt,
    lastUsedAt: null,
    lastUsedIp: null,
  });

  it('answers random calls as the original', () => {
    expect(ApiTokenCacheRepository).not.toBe(OriginalCache);
    let hits = 0;
    for (let seed = 0; seed < 300; seed++) {
      const { pick, next } = randomSource(seed);
      const [original, ported] = caches(pick([0, 1, 10, 100, 1000]));
      for (let step = 0; step < 40; step++) {
        const key = pick(['a', 'b', 'c', '']);
        const action = next();
        if (action < 0.35) {
          const offset = pick([null, null, -1, 0, 1, 5, 50, 5000]);
          const stored = token(`${step}`, offset === null ? null : new Date(Date.now() + offset));
          original.set(key, stored);
          ported.set(key, stored);
        } else if (action < 0.4) {
          original.delete(key);
          ported.delete(key);
        } else if (action < 0.6) {
          pass(pick([0, 0.5, 1, 5, 9.75, 10, 99, 1000]));
        } else {
          const expected = original.get(key);
          hits += expected ? 1 : 0;
          expect(ported.get(key)).toStrictEqual(expected);
        }
      }
    }
    expect(hits).toBeGreaterThan(500);
  });

  it('keeps an entry until its age exceeds the ttl', () => {
    for (const cache of caches(10)) {
      cache.set('a', token('1'));
      pass(10);
      expect(cache.get('a')).toMatchObject({ id: '1' });
      pass(0.25);
      expect(cache.get('a')).toBeUndefined();
    }
  });

  it('gives back the stored object', () => {
    for (const cache of caches(1000)) {
      const stored = token('1');
      cache.set('a', stored);
      expect(cache.get('a')).toBe(stored);
    }
  });

  it('forgets the least recently used of more than 10,000 tokens', () => {
    const survivors = caches(1000).map((cache) => {
      for (let index = 0; index < 10_000; index++) {
        cache.set(`${index}`, token(`${index}`));
      }
      cache.get('0');
      cache.set('1', token('again'));
      cache.delete('5');
      for (let index = 10_000; index < 10_004; index++) {
        cache.set(`${index}`, token(`${index}`));
      }
      return Array.from({ length: 10_004 }, (_, index) => index).filter((index) => cache.get(`${index}`));
    });
    expect(survivors[0]).toHaveLength(10_000);
    expect(survivors[1]).toEqual(survivors[0]);
  });

  it.each([-1, 0.5, 0, 7])('is made or refused with a ttl of %d alike', async (ttl) => {
    setTtl(Duration.fromMillis(ttl));
    const make = (Cache) => settle(() => void new Cache());
    expect(await make(ApiTokenCacheRepository)).toStrictEqual(await make(OriginalCache));
  });
});
