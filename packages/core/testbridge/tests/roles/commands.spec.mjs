import { describe, expect, it } from '@jest/globals';
import { compareCommand, runBoth } from '../../js/commands.mjs';
import { insert } from '../../js/seeds.mjs';

const CLERK = 'https://api.clerk.com';
const SECRET = { CLERK_SECRET_KEY: 'sk_test_1' };

const seedUsers =
  (...subs) =>
  (db) =>
    insert(
      db,
      'users',
      subs.map((sub) => ({ sub, name: sub, email: `${sub}@example.test` })),
    );
const mapping = JSON.stringify([
  { from: 'one', to: 'uno' },
  { from: 'two', to: 'dos' },
  { from: 'gone', to: 'ido' },
]);

describe('remap-subs', () => {
  const compare = (options) => compareCommand('remap-subs', { tables: ['users'], ...options });

  it.each([
    ['plans without a flag', [], 0],
    ['applies', ['--apply'], 0],
    ['refuses users without a mapping', ['--apply'], 1, ['one', 'two', 'other']],
    ['lists users without a mapping', [], 0, ['one', 'two', 'other']],
    ['allows users without a mapping', ['--apply', '--allow-unmapped'], 0, ['one', 'two', 'other']],
    ['refuses conflicts', ['--apply'], 1, ['one', 'uno']],
    ['lists conflicts', [], 0, ['one', 'uno']],
    ['reverses', ['--apply', '--reverse'], 0, ['uno', 'dos']],
    ['counts what it has done before', ['--apply'], 0, ['uno', 'two']],
    ['takes a short group of unknown flags', ['-ab'], 1],
    ['refuses an unknown flag', ['--force'], 1],
    ['refuses a value for a flag', ['--apply=yes'], 1],
    ['takes what follows two dashes as a file', ['--', '--apply'], 1],
  ])('%s', async (_name, args, status, subs = ['one', 'two']) => {
    const result = await compare({ args, input: mapping, seed: seedUsers(...subs) });
    expect(result.status).toBe(status);
  });

  it('reads a file', async () => {
    const { rows } = await compare({
      ...{ args: ['map.json', '--apply'], files: { 'map.json': mapping } },
      seed: seedUsers('one'),
    });
    expect(rows.users.map(({ sub }) => sub)).toEqual(['uno']);
  });

  it.each([
    ['nothing', ''],
    ['no JSON', '[{"from": "one", }]'],
    ['no list', '{}'],
    ['empty names', '[{"from": "", "to": 5}]'],
    ['a name twice', '[{"from": "one", "to": "two"}, {"from": "two", "to": "one"}]'],
  ])('refuses %s', async (_name, input) => {
    const { status, stderr } = await compare({ args: ['--apply'], input, seed: seedUsers('one') });
    expect([status, stderr.join('') === '']).toEqual([1, false]);
  });

  it('needs a database', async () => {
    const { status } = await compareCommand('remap-subs', { input: mapping, env: { POSTGRES_PORT: '1' } });
    expect(status).toBe(1);
  });

  it('needs its settings', async () => {
    const { status } = await compareCommand('remap-subs', { input: mapping, env: { POSTGRES_HOST: undefined } });
    expect(status).toBe(1);
  });
});

const BCRYPT = '$2a$10$abcdefghijklmnopqrstuv';
const person = (userId, user = {}, state = 'USER_STATE_ACTIVE') => ({
  userId,
  state,
  user: {
    profile: { firstName: ` ${userId} `, lastName: '\u200B' },
    email: { email: `${userId}@example.test`, isEmailVerified: true },
    hashedPassword: { value: BCRYPT },
    ...user,
  },
});
const exported = (change = {}) =>
  JSON.stringify({
    orgs: [
      {
        orgId: 'first',
        humanUsers: [
          person('new', { otpCode: 'JBSWY3DP' }),
          person('known', change),
          person('refused'),
          person('hash', { hashedPassword: { value: '$pbkdf2$x' } }),
          person('none', { hashedPassword: undefined, email: { email: 'none@example.test' } }),
          person('no email', { email: undefined }),
          person('locked', {}, 'USER_STATE_LOCKED'),
        ],
        userLinks: [{ userId: 'new' }],
      },
      { orgId: 'second', humanUsers: [person('elsewhere')] },
    ],
  });

const clerk = (request, body, response) => {
  const answer = (status, content) =>
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(content));
  if (request.method === 'GET') {
    return answer(200, [
      { id: 'user_known', external_id: 'known' },
      { id: 'user_other', external_id: null },
    ]);
  }
  const { external_id: externalId } = JSON.parse(body.toString());
  return externalId === 'refused'
    ? answer(422, { errors: [{ code: 'form_password_pwned', message: 'é' }] })
    : answer(200, { id: `user_${externalId}`, external_id: externalId ?? null });
};

describe('import-clerk-users', () => {
  const compare = (options) =>
    compareCommand('import-clerk-users', {
      ...{ env: SECRET, services: { [CLERK]: clerk }, reads: ['out.json'] },
      ...options,
      files: { 'users.json': exported(), ...options.files },
    });

  it.each([
    ['plans', ['users.json'], 0],
    ['plans for one organization', ['users.json', '--org', 'second'], 0],
    ['plans for two organizations', ['users.json', '--org=second', '--org', 'first'], 0],
    ['reports refused users', ['users.json', '--apply', '--mapping', 'out.json'], 1],
    ['applies', ['users.json', '--apply', '--mapping', 'out.json', '--org', 'second'], 0],
    ['needs a file', [], 1],
    ['needs a mapping', ['users.json', '--apply'], 1],
    ['needs a file that exists', ['absent.json'], 1],
    ['needs a directory for the mapping', ['users.json', '--apply', '--mapping', 'absent/out.json'], 1],
    ['refuses an unknown flag', ['users.json', '--dry-run'], 1],
    ['refuses a flag without its value', ['users.json', '--mapping'], 1],
  ])('%s', async (_name, args, status) => {
    const result = await compare({ args });
    expect(result.status).toBe(status);
  });

  it('syncs changed passwords', async () => {
    const files = { 'before.json': exported({ hashedPassword: { value: '$2a$10$before' } }) };
    const args = ['users.json', '--sync-passwords-since', 'before.json', '--apply', '--mapping', 'out.json'];
    const { requests } = await compare({ args, files });
    expect(requests.some((request) => request.startsWith('PATCH /v1/users/user_known'))).toBe(true);
  });

  it.each([
    ['a missing key', { CLERK_SECRET_KEY: undefined }],
    ['a public key', { CLERK_SECRET_KEY: 'pk_test' }],
  ])('refuses %s', async (_name, env) => {
    const { status } = await compare({ args: ['users.json'], env });
    expect(status).toBe(1);
  });

  it('refuses an export of another shape', async () => {
    const { status } = await compare({ args: ['users.json'], files: { 'users.json': '{"orgs": [{"orgId": 5}]}' } });
    expect(status).toBe(1);
  });

  it.each([
    ['refuses the key', { status: 401, body: '{"errors":[]}' }],
    ['answers no JSON', { status: 200, body: '<html>' }],
    ['answers another shape', { status: 200, body: '[{"id": 5}]' }],
  ])('fails if Clerk %s', async (_name, { status, body }) => {
    const services = { [CLERK]: (_request, _body, response) => response.writeHead(status).end(body) };
    const result = await compare({ args: ['users.json'], services });
    expect(result.status).toBe(1);
  });
});

const DOCUMENTS = ['../yucca-api-client/openapi-specs.json', '../admin-web/openapi-specs.json'];
const operationsOf = ({ paths }) =>
  Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => [`${method.toUpperCase()} ${path}`, operation]),
  );

describe('sync-openapi', () => {
  /** Whole documents are compared as soon as every route of a role is there. Until then, those that are there have to match. */
  it('writes what the original writes', async () => {
    const [typescript, rust] = await runBoth('sync-openapi', { reads: DOCUMENTS });
    expect({ ...rust, files: {} }).toEqual({ ...typescript, files: {} });
    for (const file of DOCUMENTS) {
      const [expected, actual] = [typescript, rust].map(({ files }) => JSON.parse(files[file]));
      const operations = Object.fromEntries(operationsOf(actual));
      const missing = operationsOf(expected).filter(([name]) => !(name in operations));
      if (missing.length === 0) {
        expect(rust.files[file]).toBe(typescript.files[file]);
        continue;
      }
      console.warn(`${file} has no ${missing.map(([name]) => name).join(', ')}`);
      const originals = Object.fromEntries(operationsOf(expected));
      expect(operations).toEqual(Object.fromEntries(Object.keys(operations).map((name) => [name, originals[name]])));
      const { schemas } = expected.components;
      const names = Object.keys(actual.components.schemas);
      expect(actual.components.schemas).toEqual(Object.fromEntries(names.map((name) => [name, schemas[name]])));
      expect({ ...actual, paths: {}, components: {} }).toEqual({ ...expected, paths: {}, components: {} });
    }
  });

  it.each([
    { OIDC_ADMIN_ISSUER: undefined },
    { OIDC_ADMIN_ISSUER: undefined, OIDC_ISSUER: undefined },
    { OIDC_ADMIN_ISSUER: undefined, POSTGRES_HOST: undefined },
    { POSTGRES_HOST: undefined, RESEND_API_URL: 'nowhere' },
    { RESEND_API_URL: 'nowhere', OTEL_SAMPLE_RATE: '5' },
  ])('needs the settings of both roles: %o', async (env) => {
    const { status } = await compareCommand('sync-openapi', { env });
    expect(status).toBe(1);
  });
});
