import { jest } from '@jest/globals';
import { RgwRepository as Original } from '@oracle/repositories/rgw.repository.ts';
import { RgwFleetRepository as OriginalFleet } from '@oracle/repositories/rgwFleet.repository.ts';
import { TopologyRepository as OriginalTopology } from '@oracle/repositories/topology.repository.ts';
import http from 'node:http';
import { RgwRepository } from 'src/repositories/rgw.repository.js';
import { RgwFleetRepository } from 'src/repositories/rgwFleet.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import { skipDelays, stopDate } from '../../js/clock.mjs';

const RETRIES = 10;
const json = (value) => ({ status: 200, body: JSON.stringify(value) });
const bucket = (name, objects, bytes) => ({
  bucket: name,
  usage: { 'rgw.main': { num_objects: objects, size_actual: bytes } },
});

let server;
let origin;
let answers;
let requests;

const serve = (request, response) => {
  requests.push({ method: request.method, url: request.url, headers: request.rawHeaders });
  const answer = answers.length > 1 ? answers.shift() : answers[0];
  if (answer.hangUp) {
    request.socket.destroy();
    return;
  }
  if (answer.raw) {
    const { socket } = request;
    socket.write(answer.raw, () => answer.after === 'end' && socket.end());
    return;
  }
  response.writeHead(answer.status, answer.reason, { 'Content-Type': 'application/json', ...answer.headers });
  response.end(answer.body);
};

beforeAll(async () => {
  server = http.createServer(serve);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `127.0.0.1:${server.address().port}`;
  stopDate(Date.UTC(2026, 11, 1, 12, 0, 0, 987));
});

afterAll(async () => {
  jest.useRealTimers();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const collect = async (stream) => {
  const items = [];
  try {
    for await (const item of stream) {
      items.push(item);
    }
    return { items };
  } catch (error) {
    return { items, error: describeError(error) };
  }
};

const describeError = (error) => [error.constructor.name, error.message, error.cause?.code];

const observe = async (Rgw, script, work, options) => {
  answers = structuredClone(script);
  requests = [];
  const timers = skipDelays();
  const rgw = new Rgw({
    clusterCode: 'local-dev',
    endpoint: new URL(`http://${origin}`),
    accessKeyId: 'AK',
    secretAccessKey: 'SK',
    ...options,
  });
  let outcome;
  try {
    outcome = await work(rgw);
  } catch (error) {
    outcome = { error: describeError(error) };
  } finally {
    timers.restore();
  }
  return { outcome, requests, delays: timers.delays };
};

const withNativeHttp = async (work) => {
  process.env.TESTBRIDGE_NATIVE_HTTP = '1';
  try {
    return await work();
  } finally {
    delete process.env.TESTBRIDGE_NATIVE_HTTP;
  }
};

const expectSame = async (script, work, options) => {
  const expected = await observe(Original, script, work, options);
  const actual = await observe(RgwRepository, script, work, options);
  const native = await withNativeHttp(() => observe(RgwRepository, script, work, options));
  for (const { outcome, requests } of [actual, native]) {
    expect({ outcome, requests }).toStrictEqual({ outcome: expected.outcome, requests: expected.requests });
  }
  for (const { delays } of [expected, actual, native]) {
    expect(delays).toHaveLength(expected.delays.length);
    expect(delays.filter((delay, index) => delay > 50 * 2 ** index)).toEqual([]);
  }
  return expected;
};

const stats = (rgw) => collect(rgw.getBucketStats());
const stream = (pageSize) => (rgw) => collect(rgw.getBucketStatsStream(pageSize));
const purge = (name) => (rgw) => rgw.purgeBucket(name);

describe('RgwRepository', () => {
  it('is another class than the original', () => {
    expect(RgwRepository).not.toBe(Original);
    const { constructor, ...methods } = Object.getOwnPropertyDescriptors(RgwRepository.prototype);
    expect(constructor.value).toBe(RgwRepository);
    expect(Object.keys(methods).sort()).toEqual([
      'clusterCode',
      'getBucketStats',
      'getBucketStatsStream',
      'purgeBucket',
    ]);
  });

  it('names its cluster', async () => {
    const { outcome } = await expectSame([json([])], async (rgw) => rgw.clusterCode);
    expect(outcome).toBe('local-dev');
  });

  it.each([
    ['nothing', []],
    ['usage', [bucket('a', 1, 2), bucket('b', 0, 0), bucket('c', 2 ** 53, 1.5)]],
    [
      'missing usage',
      [
        { bucket: 'a' },
        { bucket: 'b', usage: {} },
        { bucket: 'c', usage: { 'rgw.main': {} } },
        { bucket: 'd', usage: { 'rgw.multimeta': { num_objects: 4 } } },
        { bucket: 'e', usage: null },
        bucket('f', null, 3),
      ],
    ],
    ['a null entry', [bucket('a', 1, 2), null, bucket('b', 1, 2)]],
    ['an object', { a: 1 }],
    ['null', null],
    ['a number', 5],
  ])('reads a listing with %s', async (_, listing) => {
    await expectSame([json(listing)], stats);
    await expectSame([json(listing)], stream());
  });

  it.each(['', 'text', [5], [[]], [{}]].map((listing) => [listing]))(
    'finds no names in the listing %j',
    async (listing) => {
      await expectSame([json(listing)], async (rgw) => {
        const { items, error } = await stats(rgw);
        return { error, items: items.map((item) => ({ ...item, bucket: String(item.bucket) })) };
      });
    },
  );

  it('does not send anything before the first item is asked for', async () => {
    const { requests: sent } = await expectSame([json([])], async (rgw) => {
      rgw.getBucketStats();
      rgw.getBucketStatsStream();
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(sent).toEqual([]);
  });

  it('stops asking for pages when the consumer stops', async () => {
    const pages = [json([bucket('a', 1, 1), bucket('b', 1, 1)]), json([bucket('c', 1, 1)])];
    const { requests: sent } = await expectSame(pages, async (rgw) => {
      for await (const item of rgw.getBucketStatsStream(2)) {
        return item;
      }
    });
    expect(sent).toHaveLength(1);
  });

  const names = ['a b/é', "it's(1)*!", 'plus+and&eq=', '~tilde-_.', '100%', '日本', ' lead', 'x\ny'];

  it.each(names)('signs the marker %j', async (name) => {
    const pages = [json([bucket('a', 1, 1), bucket(name, 1, 1)]), json([])];
    const { requests: sent } = await expectSame(pages, stream(2));
    expect(sent).toHaveLength(2);
  });

  it('follows pages, removes duplicates and stops without progress', async () => {
    const full = [bucket('a', 1, 1), bucket('b', 2, 2)];
    const cases = [
      [[json(full), json([bucket('b', 9, 9), bucket('c', 3, 3)]), json([bucket('c', 1, 1)])], 2, 3],
      [[json(full)], 2, 2],
      [[json(full)], 1, 2],
      [[json(full)], 3, 1],
      [[json(full), json([])], 2, 2],
      [[json([bucket('', 1, 1)]), json([bucket('x', 1, 1)]), json([])], 1, 3],
      [[json(full), { status: 500, body: 'late' }], 2, 1 + RETRIES + 1],
      [[json([])], 0, 1],
      [[json(full)], 1.5, 2],
    ];
    for (const [pages, pageSize, count] of cases) {
      const { requests: sent } = await expectSame(pages, stream(pageSize));
      expect([pageSize, sent.length]).toEqual([pageSize, count]);
    }
  });

  it.each(names)('purges the bucket %j', async (name) => {
    const { requests: sent } = await expectSame([{ status: 200 }], purge(name));
    expect(sent).toMatchObject([{ method: 'DELETE' }]);
  });

  it('gives the signature that was recorded from aws4fetch', async () => {
    const options = { endpoint: new URL('http://localhost:38594') };
    const signatures = [];
    const { fetch } = globalThis;
    globalThis.fetch = async (input, init) => {
      const { method, url, headers } = new Request(input, init);
      signatures.push([method, new URL(url).search, headers.get('authorization').split('Signature=')[1]]);
      return new Response('[]');
    };
    try {
      jest.setSystemTime(Date.UTC(2026, 11, 1, 12));
      await observe(RgwRepository, [], stats, options);
      await observe(RgwRepository, [], purge('a b/é'), options);
    } finally {
      globalThis.fetch = fetch;
    }
    expect(signatures).toEqual([
      ['GET', '?format=json&stats=true', '4e7b7741d606f09ae0856a5edb542dde6e7c49dc257537cc8dcc30b22b2d9462'],
      [
        'DELETE',
        '?bucket=a+b%2F%C3%A9&purge-objects=true',
        '2a535dc0e9baffbba0b50fcaffa8396e2075bd0944ad610e033554d41354a853',
      ],
    ]);
  });

  it.each([
    [404, 'Not Found', '{"Code":"NoSuchBucket"}'],
    [403, 'Forbidden', '\uFEFFdenied é'],
    [400, 'Very Bad', ''],
    [201, 'Created', '[]'],
    [204, 'No Content', undefined],
  ])('handles the status %i', async (status, reason, body) => {
    for (const work of [stats, stream(), purge('a')]) {
      const { requests: sent } = await expectSame([{ status, reason, body }], work);
      expect(sent).toHaveLength(1);
    }
  });

  it.each([429, 500, 503, 599])('retries the status %i ten times, then reports it', async (status) => {
    for (const work of [stats, purge('a')]) {
      const { requests: sent, delays } = await expectSame([{ status, reason: 'Busy', body: 'slow down' }], work);
      expect(sent).toHaveLength(RETRIES + 1);
      expect(delays).toHaveLength(RETRIES);
    }
  });

  it('recovers when a retry succeeds', async () => {
    const script = [{ status: 503 }, { status: 429 }, json([bucket('a', 1, 1)])];
    const { outcome } = await expectSame(script, stats);
    expect(outcome.items).toHaveLength(1);
  });

  it('follows a redirect', async () => {
    const script = [{ status: 307, headers: { Location: '/elsewhere?x=1' } }, json([bucket('a', 1, 1)])];
    const { requests: sent } = await expectSame(script, stats);
    expect(sent).toHaveLength(2);
  });

  it.each(['not json', '', '[1,', '\uFEFF[]', '{"a":1}x'])('reads the body %j', async (body) => {
    await expectSame([{ status: 200, body }], stats);
  });

  it('does not retry a lost connection', async () => {
    const { requests: sent } = await expectSame([{ hangUp: true }], stats);
    expect(sent).toHaveLength(1);
  });

  it('reports an endpoint nobody listens on', async () => {
    await expectSame([json([])], stats, { endpoint: new URL('http://127.0.0.1:1') });
  });

  it('keeps only the origin of the endpoint, and refuses credentials', async () => {
    const urls = [
      `http://${origin}/ignored/path?ignored=1`,
      `http://${origin}/#fragment`,
      `http://user:secret@${origin}`,
      `http://user@${origin}/a`,
    ];
    for (const url of urls) {
      await expectSame([json([bucket('a', 1, 1)])], stats, { endpoint: new URL(url) });
    }
  });

  const head = (status, headers) => `HTTP/1.1 ${status} Odd\r\n${headers.join('\r\n')}\r\n\r\n`;
  const broken = (status) => ({ raw: head(status, ['Content-Length: 50']) + '[{"bucket":', after: 'end' });
  const stalled = (status) => ({ raw: head(status, ['Transfer-Encoding: chunked']) + '3\r\n[{"\r\n', after: 'wait' });
  const garbled = (status) => ({ raw: head(status, ['Transfer-Encoding: chunked']) + 'zz\r\n', after: 'wait' });
  const corrupt = (status) => ({
    raw: head(status, ['Content-Encoding: gzip', 'Content-Length: 5']) + 'plain',
    after: 'end',
  });
  const good = json([bucket('a', 1, 1)]);

  it.each([
    ['breaks off', broken],
    ['never ends', stalled],
    ['is garbled', garbled],
    ['is not the gzip it claims to be', corrupt],
  ])('does not read the body of an answer it ignores, which %s', async (_, answer) => {
    for (const work of [stats, stream(), purge('a')]) {
      await expectSame([answer(503), answer(429), good], work);
    }
    await expectSame([answer(404)], purge('a'));
    await expectSame([answer(200)], purge('a'));
  });

  it.each([
    ['breaks off', broken],
    ['is garbled', garbled],
    ['is not the gzip it claims to be', corrupt],
  ])('reports a body it needs, which %s', async (_, answer) => {
    for (const work of [stats, stream()]) {
      for (const status of [200, 403, 404]) {
        await expectSame([answer(status)], work);
      }
    }
    await expectSame([answer(403)], purge('a'));
  });

  it('signs with the credentials it was given', async () => {
    for (const credentials of [
      { accessKeyId: 'other', secretAccessKey: 'séc+ret/=' },
      { accessKeyId: 'A/K+', secretAccessKey: 'x'.repeat(200) },
    ]) {
      await expectSame([json([])], stats, credentials);
    }
  });
});

const site = (code, clusters) => ({
  code,
  display_name: code,
  rest_url: 'http://localhost:3010',
  default_cluster: clusters[0].code,
  clusters: clusters.map((cluster, index) => ({ display_name: 'x', active: index === 0, ...cluster })),
});
const topology = (...sites) => ({ schema_version: 1, default_site: sites[0].code, sites });

describe('RgwFleetRepository', () => {
  const variables = Object.keys(process.env).filter((name) => name.startsWith('RADOS_'));
  const saved = Object.fromEntries(variables.map((name) => [name, process.env[name]]));

  const setKeys = (keys) => {
    for (const name of Object.keys(process.env).filter((variable) => /^RADOS_.*KEY.*_.*_/.test(variable))) {
      delete process.env[name];
    }
    Object.assign(process.env, saved, keys);
  };

  afterEach(() => setKeys({}));

  const signed = async (rgw) => {
    answers = [json([])];
    requests = [];
    await collect(rgw.getBucketStats());
    return requests;
  };

  const observeFleet = async (Fleet, Topologies, steps) => {
    const topologies = new Topologies();
    const fleet = new Fleet(topologies);
    const log = [];
    for (const step of steps) {
      if (step.keys) {
        setKeys(step.keys);
      }
      if (step.topology) {
        topologies.load(step.topology);
      }
      try {
        for (const { siteCode, clusterCode, rgw } of fleet.clusters()) {
          log.push([siteCode, clusterCode, rgw.clusterCode, await signed(rgw)]);
        }
      } catch (error) {
        log.push(describeError(error));
      }
    }
    return log;
  };

  const expectSameFleet = async (steps) => {
    const expected = await observeFleet(OriginalFleet, OriginalTopology, steps);
    expect(await observeFleet(RgwFleetRepository, TopologyRepository, steps)).toStrictEqual(expected);
    return expected;
  };

  const endpoint = () => `http://${origin}`;
  const keys = (suffix) => ({ [`RADOS_ACCESS_KEY_ID_${suffix}`]: suffix, [`RADOS_SECRET_ACCESS_KEY_${suffix}`]: 'S' });

  it('is another class than the original', () => {
    expect(RgwFleetRepository).not.toBe(OriginalFleet);
  });

  it('needs a topology', async () => {
    expect(await expectSameFleet([{}])).toEqual([['Error', 'Topology has not been loaded', undefined]]);
  });

  it('connects to the clusters with an endpoint, each with its own keys', async () => {
    const loaded = topology(
      site('eu', [{ code: 'eu-west-1', rgw_admin_endpoint: endpoint() }, { code: 'eu-none' }]),
      site('us', [{ code: 'us-1', rgw_admin_endpoint: `${endpoint()}/base` }]),
    );
    const log = await expectSameFleet([{ keys: { ...keys('EU_WEST_1'), ...keys('US_1') }, topology: loaded }]);
    expect(log.map(([, code]) => code)).toEqual(['eu-west-1', 'us-1']);
    expect(JSON.stringify(log[0])).toContain('Credential=EU_WEST_1/');
  });

  it('reports missing keys, and treats an empty one as missing', async () => {
    const loaded = topology(site('eu', [{ code: 'eu-1', rgw_admin_endpoint: endpoint() }]));
    await expectSameFleet([{ keys: { RADOS_ACCESS_KEY_ID_EU_1: '' }, topology: loaded }]);
    await expectSameFleet([{ keys: { RADOS_ACCESS_KEY_ID_EU_1: 'only the id' }, topology: loaded }]);
    await expectSameFleet([{ keys: { ...keys('EU_1'), RADOS_SECRET_ACCESS_KEY_EU_1: '' }, topology: loaded }]);
  });

  it('reads the keys again only after the topology changed, and keeps trying after a failure', async () => {
    const first = topology(site('eu', [{ code: 'eu-1', rgw_admin_endpoint: endpoint() }]));
    const second = topology(site('us', [{ code: 'us-1', rgw_admin_endpoint: endpoint() }]));
    const log = await expectSameFleet([
      { keys: keys('EU_1'), topology: first },
      { keys: { ...keys('EU_1'), RADOS_ACCESS_KEY_ID_EU_1: 'rotated' } },
      { topology: first },
      { keys: { RADOS_ACCESS_KEY_ID_US_1: '' }, topology: second },
      { keys: keys('US_1') },
    ]);
    const credentials = log.map((entry) => /Credential=(\w+)/.exec(JSON.stringify(entry))?.[1]);
    expect(credentials).toEqual(['EU_1', 'EU_1', 'rotated', undefined, 'US_1']);
  });
});
