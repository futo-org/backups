import * as original from '@oracle/repositories/topology.repository.ts';
import * as ported from 'src/repositories/topology.repository.js';
import { randomSource } from '../../js/random.mjs';

const ROUNDS = 8000;

const cloneInRealm = (value) => {
  if (Array.isArray(value)) {
    return value.map((item) => cloneInRealm(item));
  }
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneInRealm(item)]))
    : value;
};

const cluster = (site, name, active) => ({ code: `${site}-${name}`, display_name: name, active });

const s3 = {
  endpoint: 'http://localhost:9000',
  region: 'eu',
  force_path_style: false,
  access_key_env: 'S3_ACCESS_KEY',
  secret_key_env: 'S3_SECRET_KEY',
  backend_source: 'file',
  backend_file: '/etc/backends',
  backend_dns_host: 'rgw.internal',
  backend_scheme: 'https',
  backend_port: '8080',
  pin_host: true,
  tls_skip_verify: false,
  probe_bucket: 'probe',
  eject_threshold: 3,
  reconcile_interval_ms: 1000,
};

const minimalS3 = { endpoint: 'https://s3.local', access_key_env: 'A', secret_key_env: '_B1' };
const dnsS3 = { ...minimalS3, backend_source: 'dns', backend_dns_host: 'rgw.internal' };

const topology = () =>
  cloneInRealm({
    schema_version: 1,
    default_site: 'local',
    sites: [
      {
        code: 'local',
        display_name: 'Local',
        description: 'here',
        rest_url: 'http://localhost:3010',
        default_cluster: 'local-dev',
        clusters: [
          { ...cluster('local', 'dev', true), rgw_admin_endpoint: 'http://localhost:9000/x?y#z', s3 },
          { ...cluster('local', 'old', false), s3: minimalS3 },
          { ...cluster('local', 'dns', false), s3: dnsS3 },
        ],
      },
      {
        code: 'eu',
        display_name: 'Europe',
        rest_url: 'https://eu.example.com',
        default_cluster: 'eu-1',
        clusters: [{ code: 'eu-1', display_name: '1', active: true }],
      },
    ],
  });

const VALUES = [
  null,
  '',
  'local',
  'local-dev',
  'eu',
  'eu-1',
  'EU',
  'a'.repeat(65),
  'file',
  'dns',
  'http',
  'https://x.example',
  'mailto:x',
  'not a url',
  '80',
  '8 0',
  'lower_env',
  0,
  1,
  1.5,
  -1,
  2 ** 53,
  true,
  false,
  [],
  {},
  [1, 'x'],
  'local\n',
  'A\n',
  '80\n',
  '٣',
  'a'.repeat(64),
  'local-',
  'constructor',
  ' https://x.example\t',
  'HTTP://X.example:80',
  'http:x',
  'http://',
  'http://a b',
  'http://ünï.example/é',
  'javascript:alert(1)',
  Number.NaN,
  Infinity,
  -0,
  1e21,
];

const CODES = ['local', 'local-dev', 'local-old', 'eu', 'eu-1', 'us'];

const RULES = [
  'Duplicate site code …',
  'Duplicate cluster code … in site …',
  'Duplicate fleet cluster code …',
  'Cluster code … must start with its site code …',
  'Cluster … requires s3.backend_file when backend_source is …',
  'Cluster … requires s3.backend_dns_host when backend_source is …',
  'Site … default_cluster … is not one of its clusters',
  'Site … must have exactly one active cluster, found 0',
  'Site … must have exactly one active cluster, found 2',
  'default_site … is not a declared site',
];

const slots = (value, found = []) => {
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value)) {
      found.push([value, key]);
      slots(value[key], found);
    }
  }
  return found;
};

const mutate = (input, { next, pick }) => {
  const [holder, key] = pick(slots(input));
  const chance = next();
  if (chance < 0.2) {
    delete holder[key];
  } else if (chance < 0.35 && Array.isArray(holder)) {
    holder.push(cloneInRealm(holder[key]));
  } else if (chance < 0.45) {
    holder[`${key}_unknown`] = pick(VALUES);
  } else if (typeof holder[key] === 'boolean' && chance < 0.8) {
    holder[key] = !holder[key];
  } else if (CODES.includes(holder[key]) && chance < 0.8) {
    holder[key] = pick(CODES);
  } else {
    holder[key] = cloneInRealm(pick(VALUES));
  }
};

const settle = (work) => {
  try {
    const value = work();
    return { value, text: JSON.stringify(value) };
  } catch (error) {
    const http = error.getResponse ? [error.getStatus(), error.getResponse()] : [];
    return { error: [error.constructor.name, error.name, error.message, ...http] };
  }
};

const expectSame = (work) => {
  const expected = settle(() => work(original));
  expect(settle(() => work(ported))).toStrictEqual(expected);
  return expected;
};

describe('topology', () => {
  it('is another module than the original', () => {
    expect(ported.TopologyRepository).not.toBe(original.TopologyRepository);
    expect(ported.parseTopology).not.toBe(original.parseTopology);
  });

  it('parses valid and mutated files like the original', () => {
    const random = randomSource(7);
    const messages = new Set();
    let accepted = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const input = topology();
      for (let count = Math.floor(random.next() * 4); count > 0; count--) {
        mutate(input, random);
      }
      const { value, error } = expectSame(({ parseTopology }) => parseTopology(input));
      accepted += value ? 1 : 0;
      for (const { message } of JSON.parse(error?.[2] ?? '[]')) {
        messages.add(message.replaceAll(/'[^']*'/g, '…'));
      }
    }
    expect(accepted).toBeGreaterThan(ROUNDS / 10);
    expect(RULES.filter((rule) => !messages.has(rule))).toEqual([]);
  });

  it.each([undefined, null, 'text', 5, [], {}].map((input) => [input]))('refuses %j like the original', (input) => {
    expect(expectSame(({ parseTopology }) => parseTopology(input)).error[0]).toBe('ZodError');
  });

  it.each([
    ['backend_file', 0],
    ['backend_dns_host', 2],
  ])('needs %s, and an empty one is none', (setting, index) => {
    for (const value of ['', undefined, null]) {
      const input = topology();
      const { s3: storage } = input.sites[0].clusters[index];
      storage[setting] = value;
      if (value === undefined) {
        delete storage[setting];
      }
      const { error } = expectSame(({ parseTopology }) => parseTopology(input));
      expect(error[2].includes(`requires s3.${setting}`)).toBe(value !== null);
    }
  });

  it('answers questions like the original', () => {
    const calls = [
      (repository) => repository.get(),
      ...[undefined, null, '', 'local', 'eu', 'nowhere'].map((code) => (repository) => repository.getSite(code)),
      ...['local', 'eu', ''].map((code) => (repository) => repository.hasSite(code)),
      ...['local-dev', 'eu-1', 'local'].map((code) => (repository) => repository.hasCluster(code)),
      (repository) => repository.getActiveCluster(repository.getSite('local')),
      (repository) => repository.getActiveCluster({ ...repository.getSite('eu'), clusters: [] }),
    ];
    for (const call of calls) {
      expectSame(({ TopologyRepository }) => call(new TopologyRepository()));
      expectSame(({ TopologyRepository }) => {
        const repository = new TopologyRepository();
        repository.load(topology());
        return call(repository);
      });
    }
  });

  it('keeps the loaded topology when another file is invalid', () => {
    const { value } = expectSame(({ TopologyRepository }) => {
      const repository = new TopologyRepository();
      const loaded = repository.load(topology());
      expect(() => repository.load({ ...topology(), default_site: 'nowhere' })).toThrow(/default_site/);
      return [loaded, repository.get()];
    });
    expect(value[0].default_site).toBe('local');
  });
});
