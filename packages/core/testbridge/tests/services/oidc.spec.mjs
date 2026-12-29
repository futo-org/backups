import { jest } from '@jest/globals';
import { adminEnv } from '@oracle/env.admin.ts';
import { apiEnv } from '@oracle/env.api.ts';
import { env } from '@oracle/env.ts';
import { AdminOidcRepository as OriginalAdmin } from '@oracle/repositories/adminOidc.repository.ts';
import { OidcRepository as Original } from '@oracle/repositories/oidc.repository.ts';
import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { AdminOidcRepository as PortedAdmin } from 'src/repositories/adminOidc.repository.js';
import { OidcRepository as Ported } from 'src/repositories/oidc.repository.js';
import { startCapture } from '../../js/capture.mjs';
import { hurryTimeouts, stopDate } from '../../js/clock.mjs';
import { settle } from '../../js/outcome.mjs';
import { randomSource } from '../../js/random.mjs';

const NOW = Date.UTC(2026, 11, 3, 4, 5, 6, 700);
const NOW_SECONDS = Math.floor(NOW / 1000);
const RANDOM_TOKEN = /^[\w-]{43}$/;

let capture;
let issuer;
let restoreTimeouts;

beforeAll(async () => {
  stopDate(NOW);
  restoreTimeouts = hurryTimeouts();
  capture = await startCapture();
  // openid-client looks for the `TypeError` of `fetch`, which belongs to another realm under Jest.
  Object.defineProperty(TypeError, Symbol.hasInstance, { value: isTypeError, configurable: true });
  issuer = capture.origin;
  const url = new URL(issuer);
  Object.assign(env, { NODE_ENV: 'development' });
  Object.assign(apiEnv, {
    OIDC_ISSUER: url,
    OIDC_CLIENT_ID: 'cid é',
    OIDC_CLIENT_SECRET: 's&cret +/é%',
    OIDC_REQUIRE_PKCE: true,
    OIDC_REDIRECT_URI: 'http://localhost:1/cb?x=1',
    OIDC_TICKET_REDIRECT_URI: 'http://localhost:1/ticket',
    OIDC_LOGOUT_REDIRECT_URI: "http://localhost:1/bye?a=b c&d='(~*)",
    OIDC_TICKET_MAX_AGE: 300,
    OIDC_DEVICE_ISSUER: url,
    OIDC_DEVICE_CLIENT_ID: 'device id',
  });
  Object.assign(adminEnv, {
    OIDC_ADMIN_ISSUER: url,
    OIDC_ADMIN_CLIENT_ID: 'admin',
    OIDC_ADMIN_CLIENT_SECRET: 'secret',
    OIDC_ADMIN_REQUIRE_PKCE: true,
    OIDC_ADMIN_REDIRECT_URI: 'http://localhost:1/admin',
    OIDC_ADMIN_LOGOUT_REDIRECT_URI: 'http://localhost:1/admin/bye',
  });
});

afterAll(async () => {
  delete TypeError[Symbol.hasInstance];
  restoreTimeouts();
  await capture.close();
  jest.useRealTimers();
});

const metadata = () => ({
  issuer,
  authorization_endpoint: `${issuer}/auth?tenant=1&scope=x`,
  token_endpoint: `${issuer}/token`,
  userinfo_endpoint: `${issuer}/me`,
  revocation_endpoint: `${issuer}/revoke`,
  device_authorization_endpoint: `${issuer}/device`,
  end_session_endpoint: `${issuer}/end?keep=1&client_id=old`,
  code_challenge_methods_supported: ['S256'],
});

const encode = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

const idToken = (clientId, claims = {}, header = { alg: 'RS256' }) => {
  const defaults = { iss: issuer, aud: clientId, sub: 's1', iat: NOW_SECONDS, exp: NOW_SECONDS + 60 };
  return `${encode(header)}.${encode({ ...defaults, ...claims })}.AAAA`;
};

const tokens = (clientId, claims, header, extra = {}) => ({
  body: { access_token: 'at', token_type: 'Bearer', id_token: idToken(clientId, claims, header), ...extra },
});

const refused = (status, error, headers = {}) => ({ status, headers, body: error });

const provider =
  (answers = {}) =>
  (request) => {
    const [path] = request.url.split('?');
    const answer = path.startsWith('/.well-known') ? (answers.discovery ?? { body: metadata() }) : answers[path];
    return typeof answer === 'function' ? answer(request) : (answer ?? { status: 404 });
  };

const isTypeError = (value) => types.isNativeError(value) && value.name === 'TypeError';

const isPortrait = (value) => value?.class !== undefined;

// Rust drops what neither a caller nor a log can see of a cause: the class of an error, and data behind an inner one.
const visibleCause = (cause, isInner) => {
  if (!isPortrait(cause)) {
    return isInner ? undefined : (cause?.response ?? cause);
  }
  const { name, message, own } = cause;
  if (name === 'NonError') {
    return isInner ? undefined : (own.status ?? own);
  }
  return { name, message, code: own.code, cause: visibleCause(own.cause, true) };
};

const visible = ({ returned, thrown }) => {
  if (!thrown) {
    return { returned };
  }
  const { cause, ...own } = thrown.own;
  // openid-client does not export this class, so the bridge makes a plain error of it.
  const isUnknown = thrown.name === 'OperationProcessingError';
  return { ...thrown, ...(isUnknown && { class: 'Error' }), own: { ...own, cause: visibleCause(cause, false) } };
};

const observe = async (Repository, answers, run) => {
  capture.requests.length = 0;
  capture.respond = provider(answers());
  const repository = new Repository();
  const outcome = await settle(async () => {
    await repository.onModuleInit();
    return run(repository);
  });
  return { outcome: visible(outcome), requests: [...capture.requests] };
};

const compareWith = (OriginalClass, PortedClass) => async (answers, run) => {
  const expected = await observe(OriginalClass, answers, run);
  const actual = await observe(PortedClass, answers, run);
  expect(actual).toStrictEqual(expected);
  expect(expected.requests.length).toBeGreaterThan(0);
  return expected;
};

const compare = compareWith(Original, Ported);
const compareAdmin = compareWith(OriginalAdmin, PortedAdmin);

const sha256 = (value) => createHash('sha256').update(value).digest('base64url');

const withoutRandom = ({ redirectTo, state, codeVerifier }, { hasState, hasChallenge }) => {
  const url = new URL(redirectTo);
  expect(url.searchParams.get('state')).toBe(state);
  if (!hasState) {
    expect(state).toMatch(RANDOM_TOKEN);
    url.searchParams.set('state', 'random');
  }
  if (!hasChallenge) {
    expect(codeVerifier).toMatch(RANDOM_TOKEN);
    expect(url.searchParams.get('code_challenge')).toBe(sha256(codeVerifier));
    url.searchParams.set('code_challenge', 'random');
  }
  return { url: url.href, state: hasState ? state : 'random', codeVerifier: hasChallenge ? codeVerifier : 'random' };
};

const text = { 'content-type': 'text/plain' };
const challenge = { 'www-authenticate': 'Bearer error="invalid_token"' };

/** Answers that end after their headers, which decide what openid-client makes of them. */
const unfinished = (success) =>
  Object.fromEntries(
    ['broken', 'stalled'].flatMap((ending) => [
      [`a ${ending} answer`, { ...success, ending }],
      [`a ${ending} answer typed as text`, { ...success, headers: text, ending }],
      [`a ${ending} refusal`, { ...refused(400, { error: 'invalid_grant' }), ending }],
      [`a ${ending} refusal typed as text`, { ...refused(400, { error: 'x' }, text), ending }],
      [`a ${ending} challenge`, { ...refused(401, {}, challenge), ending }],
      [`a ${ending} server error`, { ...refused(503, {}), ending }],
    ]),
  );

const authorizeCases = [
  [undefined, undefined],
  ['', undefined],
  [undefined, ''],
  ['challenge', undefined],
  ['challenge', "st'(~*)é &="],
  [undefined, 'state'],
];

const callbackCases = {
  good: {},
  'with a name and an address': { claims: { name: 'N', email: 'e@x.y', groups: ['a'], nested: { b: null } } },
  'with a name only': { claims: { name: 'N' } },
  'expired within the tolerance': { claims: { exp: NOW_SECONDS - 29 } },
  'expired at the tolerance': { claims: { exp: NOW_SECONDS - 30 } },
  'expired beyond the tolerance': { claims: { exp: NOW_SECONDS - 31 } },
  'issued in the future': { claims: { iat: NOW_SECONDS + 1000 } },
  'not yet valid': { claims: { nbf: NOW_SECONDS + 40 } },
  HS256: { header: { alg: 'HS256' } },
  ES256: { header: { alg: 'ES256' } },
  none: { header: { alg: 'none' } },
  'no algorithm': { header: {} },
  'a critical header': { header: { alg: 'RS256', crit: ['x'] } },
  'an unexpected nonce': { claims: { nonce: 'x' } },
  'another audience': { claims: { aud: 'z' } },
  'several audiences': { claims: { aud: ['cid é', 'z'] } },
  'several audiences and azp': { claims: { aud: ['cid é', 'z'], azp: 'cid é' } },
  'another azp': { claims: { aud: ['cid é', 'z'], azp: 'z' } },
  'another issuer': { claims: { iss: 'http://localhost/' } },
  'a sub that is a number': { claims: { sub: 1 } },
  'an empty sub': { claims: { sub: '' } },
  'an exp that is text': { claims: { exp: '9' } },
  'no iat': { claims: { iat: undefined } },
  'a negative auth_time': { claims: { auth_time: -1 } },
  'a recent auth_time': { claims: { auth_time: NOW_SECONDS - 329 } },
  'the oldest auth_time': { claims: { auth_time: NOW_SECONDS - 330 } },
  'an old auth_time': { claims: { auth_time: NOW_SECONDS - 331 } },
  'an unusual token type': { extra: { token_type: 'mac' } },
  'more tokens': { extra: { expires_in: 60, refresh_token: 'r', scope: 'openid' } },
  'an expires_in that is text': { extra: { expires_in: '60' } },
  'an expires_in that is no number': { extra: { expires_in: 'soon' } },
  'an empty access token': { extra: { access_token: '' } },
  'an id token of two parts': { extra: { id_token: 'a.b' } },
  'an id token of four parts': { extra: { id_token: 'a.b.c.d' } },
  'an encrypted id token': { extra: { id_token: 'a.b.c.d.e' } },
  'an id token that is not base64': { extra: { id_token: '*.*.*' } },
  'an id token that is not JSON': { extra: { id_token: `${encode('x')}.${encode('y')}.AAAA` } },
  'an id token with an array': { extra: { id_token: `${encode({ alg: 'RS256' })}.${encode([])}.AAAA` } },
  'an id token without signature': { extra: { id_token: `${encode({ alg: 'RS256' })}.${encode({})}.` } },
  'no id token': { token: () => ({ body: { access_token: 'at', token_type: 'bearer' } }) },
  'an id token that is null': { extra: { id_token: null } },
  'an answer that is not JSON': { token: () => ({ body: 'nope' }) },
  'an answer that is an array': { token: () => ({ body: [] }) },
  'an answer typed as text': {
    token: () => ({ headers: { 'content-type': 'text/plain' }, body: { access_token: 'at', token_type: 'bearer' } }),
  },
  'an answer with a charset': {
    token: () => ({ ...tokens('cid é'), headers: { 'content-type': 'application/json; charset=utf-8' } }),
  },
  'an invalid grant': { token: () => refused(400, { error: 'invalid_grant', error_description: 'd é' }) },
  'an error without a name': { token: () => refused(400, { message: 'x' }) },
  'an error that is text': { token: () => refused(400, { error: 'x' }, { 'content-type': 'text/plain' }) },
  'an error with an address': { token: () => refused(400, { error: 'x', error_uri: 'https://e', extra: 1 }) },
  'a server error': { token: () => refused(500, { error: 'x' }) },
  'an empty server error': { token: () => refused(502, '') },
  'a challenge': {
    token: () =>
      refused(401, { error: 'invalid_client' }, { 'www-authenticate': 'Basic realm="x y", charset="UTF-8"' }),
  },
  'two challenges': {
    token: () => refused(401, {}, { 'www-authenticate': 'Bearer error="invalid_token", Basic realm="a\\"b", DPoP' }),
  },
  'a redirect': { token: () => refused(302, {}, { location: '/x' }) },
  'an unexpected success': { token: () => ({ ...tokens('cid é'), status: 201 }) },
  'a dropped connection': { token: () => 'drop' },
  ...Object.fromEntries(
    Object.entries(unfinished({ body: { access_token: 'at', token_type: 'bearer' } })).map(([name, answer]) => [
      name,
      { token: () => answer },
    ]),
  ),
};

const callbackUrls = {
  'its own issuer': (origin) => `code=C&state=S&iss=${encodeURIComponent(origin)}`,
  'another issuer': () => 'code=C&state=S&iss=zz',
  'a repeated state': () => 'code=C&state=S&state=S',
  'a repeated code': () => 'code=C&code=D&state=S',
  'an id token': () => 'code=C&state=S&id_token=x',
  'a response': () => 'code=C&state=S&response=x',
  'another state': () => 'code=C&state=T',
  'no state': () => 'code=C',
  'no code': () => 'state=S',
  'an empty code': () => 'code=&state=S',
  'a denial': () => 'error=access_denied&error_description=No+way&state=S',
  'nothing at all': () => '',
  'a session state': () => 'code=C&state=S&session_state=abc',
};

const callbackUrl = (query = 'code=C%2B1&state=S') => new URL(`http://localhost:1/cb?${query}`);

const userInfoCases = {
  good: { body: { sub: 's1', name: 'N', email: 'e@x.y', zoneinfo: null } },
  'another sub': { body: { sub: 's2' } },
  'no sub': { body: { name: 'N' } },
  'not JSON': { body: 'nope' },
  'an empty answer': { body: '' },
  'a signed answer': { headers: { 'content-type': 'application/jwt' }, body: 'a.b.c' },
  'an expired token': refused(401, { error: 'invalid_token' }),
  'an expired token and a challenge': refused(401, {}, { 'www-authenticate': 'Bearer error="invalid_token"' }),
  'an empty 401': refused(401, ''),
  'a 401 with a broken challenge': refused(401, {}, { 'www-authenticate': '=' }),
  'a 403': refused(403, { error: 'insufficient_scope' }),
  'a server error': refused(500, {}),
  'a dropped connection': 'drop',
  'a broken signed answer': { headers: { 'content-type': 'application/jwt' }, body: 'a.b.c', ending: 'broken' },
  'a stalled signed answer': { headers: { 'content-type': 'application/jwt' }, body: 'a.b.c', ending: 'stalled' },
  ...unfinished({ body: { sub: 's1' } }),
};

const discoveryCases = {
  good: () => ({ body: metadata() }),
  'no PKCE': () => ({ body: { ...metadata(), code_challenge_methods_supported: undefined } }),
  'plain PKCE': () => ({ body: { ...metadata(), code_challenge_methods_supported: ['plain'] } }),
  'another issuer': () => ({ body: { ...metadata(), issuer: 'https://other' } }),
  'an issuer with a slash': () => ({ body: { ...metadata(), issuer: `${issuer}/` } }),
  'no issuer': () => ({ body: {} }),
  'an array': () => ({ body: [] }),
  'not JSON': () => ({ body: '<html>' }),
  'typed as text': () => ({ headers: { 'content-type': 'text/html' }, body: metadata() }),
  missing: () => refused(404, {}),
  'a server error': () => refused(503, 'x'),
  'a redirect': () => refused(301, '', { location: '/y' }),
  dropped: () => 'drop',
  broken: () => ({ body: metadata(), ending: 'broken' }),
  stalled: () => ({ body: metadata(), ending: 'stalled' }),
  'broken and missing': () => ({ ...refused(404, {}), ending: 'broken' }),
};

describe('OidcRepository', () => {
  it('has the same methods', () => {
    expect(Ported).not.toBe(Original);
    expect(PortedAdmin).not.toBe(OriginalAdmin);
  });

  describe('discovery', () => {
    it.each(Object.entries(discoveryCases))('%s', async (_, discovery) => {
      await compare(
        () => ({ discovery: discovery() }),
        () => 'started',
      );
      await compareAdmin(
        () => ({ discovery: discovery() }),
        () => 'started',
      );
    });

    it('starts without PKCE when it is not required', async () => {
      Object.assign(apiEnv, { OIDC_REQUIRE_PKCE: false });
      const discovery = { body: { ...metadata(), code_challenge_methods_supported: [] } };
      const { outcome } = await compare(
        () => ({ discovery }),
        (oidc) => oidc.logout(),
      );
      Object.assign(apiEnv, { OIDC_REQUIRE_PKCE: true });
      expect(outcome.returned).toBeDefined();
    });

    it.each(['https://', 'http://'])('refuses plain addresses outside development, %s', async (scheme) => {
      Object.assign(env, { NODE_ENV: 'production' });
      const { host } = new URL(issuer);
      Object.assign(apiEnv, { OIDC_ISSUER: new URL(`${scheme}${host}`) });
      const failures = [];
      for (const Repository of [Original, Ported]) {
        failures.push(visible(await settle(() => new Repository().onModuleInit())));
      }
      Object.assign(env, { NODE_ENV: 'development' });
      Object.assign(apiEnv, { OIDC_ISSUER: new URL(issuer) });
      expect(failures[0].message).toBe(scheme === 'http://' ? 'only requests to HTTPS are allowed' : 'fetch failed');
      expect(failures[1]).toStrictEqual(failures[0]);
    });
  });

  it.each(authorizeCases)('authorize(%j, %j)', async (codeChallenge, state) => {
    const given = { hasState: state !== undefined, hasChallenge: Boolean(codeChallenge) };
    const authorize = async (oidc) => withoutRandom(await oidc.authorize(codeChallenge, state), given);
    await compare(() => ({}), authorize);
    await compareAdmin(() => ({}), authorize);
  });

  it('never repeats a state or a verifier', async () => {
    capture.respond = provider();
    const oidc = new Ported();
    await oidc.onModuleInit();
    const seen = new Set();
    for (let round = 0; round < 50; round++) {
      const { state, codeVerifier } = await oidc.authorize();
      seen.add(state).add(codeVerifier);
    }
    expect(seen.size).toBe(100);
  });

  it.each([
    ['state', 'verifier', 'user@example.com'],
    ['', '', ''],
    ["é'(~*) &=", 'v'.repeat(128), 'a+b@c.é'],
  ])('authorizeTicket(%j, %j, %j)', async (...parameters) => {
    await compare(
      () => ({}),
      (oidc) => oidc.authorizeTicket(...parameters),
    );
  });

  describe.each(Object.entries(callbackCases))('a token answer: %s', (_, { claims, header, extra, token }) => {
    const answers = (clientId) => () => ({
      '/token': token ? token() : tokens(clientId, claims, header, extra),
      '/me': { body: { sub: 's1', name: 'From userinfo', email: 'u@x.y' } },
    });

    it('callback', () => compare(answers('cid é'), (oidc) => oidc.callback(callbackUrl(), 'S', 'V')));
    it('callbackTicket', () => compare(answers('cid é'), (oidc) => oidc.callbackTicket(callbackUrl(), 'S', 'V')));
    it('pollDeviceCode', () => compare(answers('device id'), (oidc) => oidc.pollDeviceCode('dc')));
    it('the admin callback', () =>
      compareAdmin(answers('admin'), async (oidc) => {
        const response = await oidc.callback(callbackUrl(), 'S', 'V');
        const { access_token, token_type, id_token, expires_in, refresh_token, scope } = response;
        return [
          { access_token, token_type, id_token, expires_in, refresh_token, scope },
          response.claims(),
          response.expiresIn(),
        ];
      }));
  });

  it.each(Object.entries(callbackUrls))('a callback address with %s', async (_, query) => {
    const answers = () => ({ '/token': tokens('cid é', { name: 'N', email: 'e' }) });
    await compare(answers, (oidc) => oidc.callback(callbackUrl(query(issuer)), 'S', 'V'));
    await compare(answers, (oidc) => oidc.callbackTicket(callbackUrl(query(issuer)), 'S', 'V'));
  });

  it.each(Object.entries(userInfoCases))('userinfo: %s', async (_, me) => {
    await compare(
      () => ({ '/token': tokens('cid é'), '/me': me }),
      (oidc) => oidc.callback(callbackUrl(), 'S', 'V'),
    );
    await compareAdmin(
      () => ({ '/me': me }),
      (oidc) => oidc.fetchUserInfo('at', 's1'),
    );
  });

  it('reads random challenges alike', async () => {
    const pieces = [
      ...['Bearer', 'basic', 'DPoP', 'error', 'realm', 'Error', 'a68', 'x-y!'],
      ...['=', '=', ' = ', '==', ',', ', ', ' ,', ',,', ' ', '\t', '/', '"', '\\', '\\"', ';'],
      ...['"invalid_token"', '"a, b=c"', String.raw`"q\"uo\\te"`, '""', '"é"', 'invalid', 'YWJj==', 'error="x"'],
    ];
    const names = new Set();
    for (let seed = 0; seed < 1500; seed++) {
      const { pick, list } = randomSource(seed);
      const header = pick(['Bearer ', 'Bearer ', 'Basic realm="x", ', '']) + list(10, () => pick(pieces)).join('');
      const me = refused(pick([200, 401, 403]), { sub: 's1' }, { 'www-authenticate': header });
      const parameters = ['at', 's1'];
      try {
        const { outcome } = await compareAdmin(
          () => ({ '/me': me }),
          (oidc) => oidc.fetchUserInfo(...parameters),
        );
        names.add(outcome.name ?? 'returned');
      } catch (error) {
        error.message = `${header}: ${error.message}`;
        throw error;
      }
    }
    expect([...names].sort()).toEqual(['ClientError', 'WWWAuthenticateChallengeError', 'returned']);
  }, 120_000);

  it('userinfo tokens a header cannot hold', async () => {
    for (const token of ['', 'a b', 'a\nb', ' é ', '€']) {
      await compareAdmin(
        () => ({ '/me': userInfoCases.good }),
        (oidc) => oidc.fetchUserInfo(token, 's1'),
      );
    }
  });

  it.each([undefined, 'end?x=1', 'end'])('logout with the endpoint %j', async (path) => {
    const discovery = () => ({ body: { ...metadata(), end_session_endpoint: path && `${issuer}/${path}` } });
    await compare(
      () => ({ discovery: discovery() }),
      (oidc) => oidc.logout(),
    );
    await compareAdmin(
      () => ({ discovery: discovery() }),
      (oidc) => oidc.logout(),
    );
  });

  it.each([
    ['good', { body: '' }],
    ['refused', refused(400, { error: 'unsupported_token_type' })],
    ['a challenge', refused(401, {}, { 'www-authenticate': 'Basic realm="x"' })],
    ['a server error', refused(503, 'x')],
    ['dropped', 'drop'],
    ...Object.entries(unfinished({ body: 'x' })),
  ])('revoke: %s', async (_, answer) => {
    await compare(
      () => ({ '/revoke': answer }),
      (oidc) => oidc.revoke('t+/= é'),
    );
  });

  const device = (extra = {}) => ({
    body: {
      device_code: 'dc',
      user_code: 'UC',
      verification_uri: 'https://v',
      expires_in: 600,
      interval: 0.01,
      ...extra,
    },
  });

  const deviceCases = {
    good: device(),
    'a complete address': device({ verification_uri_complete: 'https://v?c=UC' }),
    'an expiry in text': device({ expires_in: '600', interval: undefined }),
    'no user code': device({ user_code: undefined }),
    'no expiry': device({ expires_in: undefined }),
    'a zero interval': device({ interval: 0 }),
    refused: refused(400, { error: 'invalid_client' }),
    'not JSON': { body: 'x' },
    dropped: 'drop',
    ...unfinished(device()),
  };

  it.each(Object.entries(deviceCases))('initiateDeviceCode: %s', async (_, answer) => {
    await compare(
      () => ({ '/device': answer }),
      (oidc) => oidc.initiateDeviceCode(),
    );
  });

  it.each(['authorization_pending', 'slow_down', 'expired_token', 'invalid_grant', 'access_denied', 'invalid_request'])(
    'pollDeviceCode: %s',
    async (error) => {
      await compare(
        () => ({ '/token': refused(400, { error }) }),
        (oidc) => oidc.pollDeviceCode('d/c é'),
      );
    },
  );

  const pending = refused(400, { error: 'authorization_pending' });
  const flows = {
    'approved at once': [() => tokens('device id')],
    'approved later': [pending, pending, () => tokens('device id', { name: 'N', email: 'e' })],
    denied: [pending, refused(400, { error: 'access_denied', error_description: 'd' })],
    expired: [refused(400, { error: 'expired_token' })],
    unavailable: [refused(503, {}, { 'retry-after': '0' }), () => tokens('device id', { name: 'N', email: 'e' })],
    dropped: ['drop'],
    'slowed down': [
      refused(400, { error: 'slow_down' }, { 'retry-after': '0' }),
      () => tokens('device id', { name: 'N', email: 'e' }),
    ],
    'asked to come back later': [
      refused(400, { error: 'authorization_pending' }, { 'retry-after': '1' }),
      () => tokens('device id', { name: 'N', email: 'e' }),
    ],
    'asked to come back at a time': [
      refused(503, {}, { 'retry-after': new Date(NOW + 300).toUTCString() }),
      refused(503, {}, { 'retry-after': new Date(NOW + 1300).toUTCString() }),
      () => tokens('device id', { name: 'N', email: 'e' }),
    ],
    'asked to come back at no time': [refused(503, {}, { 'retry-after': 'soon' })],
    'pending and asked to come back at no time': [
      refused(400, { error: 'authorization_pending' }, { 'retry-after': 'soon' }),
      refused(400, { error: 'expired_token' }),
    ],
    'asked to come back in the past': [refused(503, {}, { 'retry-after': new Date(0).toUTCString() })],
    'unavailable and broken': [
      { ...refused(503, {}, { 'retry-after': '0' }), ending: 'broken' },
      () => tokens('device id', { name: 'N', email: 'e' }),
    ],
    'pending and broken': [{ ...refused(400, { error: 'authorization_pending' }), ending: 'broken' }],
    ...Object.fromEntries(
      Object.entries(unfinished({ body: { access_token: 'at', token_type: 'bearer' } })).map(([name, answer]) => [
        name,
        [answer],
      ]),
    ),
  };

  it.each(Object.entries(flows))(
    'deviceFlow: %s',
    async (_, sequence) => {
      const answers = () => {
        let index = 0;
        const token = () => {
          const answer = sequence[Math.min(index++, sequence.length - 1)];
          return typeof answer === 'function' ? answer() : answer;
        };
        return { '/device': device(), '/token': token, '/me': { body: { sub: 's1', name: 'U' } } };
      };
      await compare(answers, async (oidc) => {
        const { userCode, verificationUri, claims } = await oidc.deviceFlow();
        return { userCode, verificationUri, claims: visible(await settle(() => claims)) };
      });
    },
    60_000,
  );

  it.each([0, 0.05, 0.0015, 1.5, 4_294_967.295, 4_294_967.296, 4_294_967.297, 1e7, 1e300, '9007199254740993', -0])(
    'deviceFlow with a code that expires in %j',
    async (expiresIn) => {
      const answers = () => ({
        '/device': device({ expires_in: expiresIn }),
        '/token': pending,
        '/me': { body: { sub: 's1', name: 'U' } },
      });
      const limited = async (oidc) => {
        const { claims } = await oidc.deviceFlow();
        return visible(await settle(() => claims));
      };
      const [expected, actual] = [await observe(Original, answers, limited), await observe(Ported, answers, limited)];
      expect(actual.outcome).toStrictEqual(expected.outcome);
      expect(actual.requests.length > 2).toBe(expected.requests.length > 2);
    },
  );

  it('matches for random answers', async () => {
    const outcomes = new Set();
    for (let seed = 0; seed < 300; seed++) {
      const answers = () => {
        const { pick, partial } = randomSource(seed);
        const claims = partial(
          {
            aud: pick(['cid é', 'z', ['cid é'], []]),
            exp: pick([NOW_SECONDS + 1, NOW_SECONDS - 60, null, 1.5]),
            nbf: pick([NOW_SECONDS, NOW_SECONDS + 60, 'x']),
            name: pick(['N', '', null, 1]),
            email: pick(['e@x.y', null]),
            auth_time: pick([NOW_SECONDS, 0, 'x']),
            sub: pick(['s1', 's2']),
          },
          0.6,
        );
        const me = partial({ sub: 's1', name: pick(['U', null]), email: 'u@x.y', email_verified: true }, 0.2);
        return { '/token': tokens('cid é', claims), '/me': { status: pick([200, 200, 200, 401]), body: me } };
      };
      try {
        const { outcome } = await compare(answers, (oidc) => oidc.callback(callbackUrl(), 'S', 'V'));
        await compare(answers, (oidc) => oidc.callbackTicket(callbackUrl(), 'S', 'V'));
        outcomes.add(outcome.message ?? 'returned');
      } catch (error) {
        error.message = `seed ${seed}: ${error.message}`;
        throw error;
      }
    }
    expect(outcomes.size).toBeGreaterThan(5);
  });
});
