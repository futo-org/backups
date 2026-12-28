import { jest } from '@jest/globals';
import * as zod from 'zod';
import { randomSource } from '../../../testbridge/js/random.mjs';
import { safeParse } from './rust.mjs';

const ROUNDS = 4000;

const parsed = [];

const recorded = (schema) => {
  const and = schema.and.bind(schema);
  schema.parse = () => parsed.push(schema);
  schema.and = (other) => recorded(and(other));
  return schema;
};

jest.unstable_mockModule('zod', () => ({
  ...zod,
  z: { ...zod.z, object: (...parameters) => recorded(zod.z.object(...parameters)) },
}));

const { envSchema, jwtKeys } = await import('@oracle/env.ts');
const roleSchema = async (load) => {
  await load();
  return parsed.pop();
};
const roles = {
  api: await roleSchema(() => import('@oracle/env.api.ts')),
  admin: await roleSchema(() => import('@oracle/env.admin.ts')),
  worker: await roleSchema(() => import('@oracle/env.worker.ts')),
};
const ported = {
  env: safeParse('env', 'parseEnv'),
  jwtKeys: safeParse('env', 'parseJwtKeys'),
  api: safeParse('env.api', 'parseApiEnv'),
  admin: safeParse('env.admin', 'parseAdminEnv'),
  worker: safeParse('env.worker', 'parseWorkerEnv'),
};

const plain = (value) => {
  if (value instanceof URL) {
    return value.href;
  }
  return typeof value?.toMillis === 'function' ? value.toMillis() : value;
};

const outcome = ({ data, error }) => ({
  data: data && Object.fromEntries(Object.entries(data).map(([name, value]) => [name, plain(value)])),
  issues: error && JSON.parse(JSON.stringify(error.issues)),
});

const VALID = {
  NODE_ENV: 'production',
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5433',
  POSTGRES_USERNAME: 'postgres',
  POSTGRES_PASSWORD: 'postgres',
  POSTGRES_DATABASE: 'yucca',
  POSTGRES_SSL: 'verify-full',
  TOPOLOGY_FILE: './topology.json',
  LEGACY_SITE_CODE: 'local',
  LEGACY_STORAGE_CLUSTER_CODE: 'local-dev',
  DISCORD_INVITE_RECYCLING_ENABLED: 'true',
  WEB_BASE_URL: 'https://backups.example',
  EMAIL_UNSUBSCRIBE_SECRET: 'secret',
  EMAIL_POSTAL_ADDRESS: 'Somewhere 1',
  STRIPE_SECRET_KEY: 'rk_live_1',
  STRIPE_WEBHOOK_SECRET: 'whsec_1',
  STRIPE_PRICE_ID: 'price_1',
  STRIPE_PUBLISHABLE_KEY: 'pk_live_1',
  BILLING_RETURN_URL: 'https://backups.example/billing',
  BILLING_SELF_MANAGED_COUNTRIES: 'us, CA',
  BILLING_REFUSED_COUNTRIES: 'uk,RU',
  BILLING_STARTS_AT: '2027-01-01',
  BILLING_MINIMUM_MEGABYTE_MONTHS: '1000',
  BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE: '300',
  BILLING_MINIMUM_CHARGE: '4200',
  BILLING_MAX_CARRIED_PERIODS: '3',
  JWT_PRIVATE_KEY: 'key',
  JWT_HYBRID_PRIVATE_KEY: 'hybrid',
  YUCCA_API_PORT: '3020',
  JWT_EXPIRES_IN: '30m',
  API_TOKEN_CACHE_TTL: '45',
  INTERNAL_SECRET: 'internal',
  SUPPORT_LOGS_URL: 'http://logs.example',
  OIDC_ISSUER: 'https://id.example',
  OIDC_CLIENT_ID: 'client',
  OIDC_CLIENT_SECRET: 'secret',
  OIDC_ALLOW_INSECURE: 'true',
  OIDC_REQUIRE_PKCE: 'true',
  OIDC_REDIRECT_URI: 'https://backups.example/callback',
  OIDC_LOGOUT_REDIRECT_URI: 'https://backups.example/logout',
  OIDC_TICKET_REDIRECT_URI: 'https://backups.example/ticket',
  OIDC_TICKET_MAX_AGE: '60',
  OIDC_SCOPE: 'openid',
  OIDC_DEVICE_ISSUER: 'https://id.example/device?x=1#y',
  OIDC_DEVICE_CLIENT_ID: 'device',
  OIDC_DEVICE_ALLOW_INSECURE: 'false',
  OIDC_DEVICE_SCOPE: 'openid',
  TICKET_TTL: '1.5',
  API_ROOT: 'http://localhost:3020/api',
  RESEND_WEBHOOK_SECRET: 'whsec_2',
  YUCCA_ADMIN_API_PORT: '3030',
  RESTIC_JWT_PRIVATE_KEY: 'key',
  RESTIC_JWT_HYBRID_PRIVATE_KEY: 'key',
  RESTIC_JWT_EXPIRES_IN: '1 H',
  FUTO_BACKUPS_BOT_URL: 'http://bot',
  COLUMBO_URL: 'http://columbo',
  CLERK_SECRET_KEY: 'sk_test_1',
  OIDC_ADMIN_ISSUER: 'HTTPS://Admin.Example:443',
  OIDC_ADMIN_CLIENT_ID: 'admin',
  OIDC_ADMIN_CLIENT_SECRET: 'secret',
  OIDC_ADMIN_ALLOW_INSECURE: '',
  OIDC_ADMIN_REQUIRE_PKCE: '0',
  OIDC_ADMIN_REDIRECT_URI: 'https://admin.example/callback',
  OIDC_ADMIN_LOGOUT_REDIRECT_URI: 'https://admin.example/logout',
  OIDC_ADMIN_SCOPE: 'openid',
  YUCCA_METRICS_WORKER_PORT: '3050',
  RADOS_ACCESS_KEY_ID: 'access',
  RADOS_SECRET_ACCESS_KEY: 'secret',
  ACCOUNT_DELETION_DELAY_HOURS: '1.25',
  RADOS_ENDPOINT: 'http://rgw:9000',
};

const TRICKY = [
  ...['', ' ', '0', '-0', '-1', '1.5', ' 42 ', '0x10', '1e3', '1e999', 'NaN', 'Infinity', '9007199254740993', '999'],
  ...['true', 'false', 'TRUE', 'test', 'provision', 'staging', 'require', 'null', 'é', '\n'],
  ...['http://', 'http://a b', 'mailto:x@y.z', ' https://spaced.example ', 'https://ünï.example/ä?ö', 'localhost:80'],
  ...['1d', '10 ms', '5S', '1.5h', '1 day', '1d ', '2027-02-29', '2028-02-29', '2027-1-1', '2027-01-01T00:00:00Z'],
  ...['EU', 'us', 'US,,ca,', 'uk, ru', 'USA', 'SU', 'ZZ', 'U1', 'ß', ',', 'US\u00A0,\uFEFFDD', 'FX', 'XK', 'AC'],
  ...['sk_test_', 'sk_live_x', 'pk_test_x', 'whsec_', 'price_', 'prod_1', 'sk_', 'SK_test_1'],
];

const compare = (name, schema, input) =>
  expect({ input, ...outcome(ported[name](input)) }).toStrictEqual({ input, ...outcome(schema.safeParse(input)) });

const { pick, partial } = randomSource(20_260_102);

describe.each(Object.entries({ env: envSchema, jwtKeys, ...roles }))('%s settings', (name, schema) => {
  const names = Object.keys(outcome(schema.safeParse(VALID)).data);

  it('are all read from a complete environment', () => {
    expect(names.length).toBeGreaterThan(1);
    compare(name, schema, VALID);
  });

  it('report every missing setting', () => compare(name, schema, {}));

  it.each(names)('read %s as zod does', (setting) => {
    for (const value of [undefined, null, 5, true, [], {}, ...TRICKY]) {
      compare(name, schema, { ...VALID, [setting]: value });
    }
    const { [setting]: _, ...others } = VALID;
    compare(name, schema, others);
  });

  it('read random environments as zod does', () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const changes = Object.fromEntries(Array.from({ length: 3 }, () => [pick(names), pick(TRICKY)]));
      compare(name, schema, { ...partial(VALID, round % 2 === 0 ? 0.03 : 0.5), ...changes });
    }
  });

  it.each([undefined, null, 5, 'text', []])('refuse %j instead of an environment', (input) =>
    compare(name, schema, input),
  );
});

describe('role modules', () => {
  const withoutCustomerApi = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name !== 'YUCCA_API_PORT' && (!name.startsWith('OIDC_') || name.startsWith('OIDC_ADMIN_')),
    ),
  );

  it.each(['env', 'admin', 'worker'])('%s settings load without the customer API settings', (name) => {
    expect(ported[name](withoutCustomerApi)).toMatchObject({ success: true });
  });

  it('api settings do not', () => {
    expect(ported.api(withoutCustomerApi).success).toBe(false);
    compare('api', roles.api, withoutCustomerApi);
  });
});
