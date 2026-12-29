import { jest } from '@jest/globals';
import { adminEnv } from '@oracle/env.admin.ts';
import { env } from '@oracle/env.ts';
import { AdminOidcRepository as OriginalOidc } from '@oracle/repositories/adminOidc.repository.ts';
import { AuthService as OriginalAuth } from '@oracle/services/admin/auth.service.ts';
import { createHash, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { types } from 'node:util';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { ResticJwtRepository } from 'src/repositories/resticJwt.repository.js';
import { AuthService } from 'src/services/admin/auth.service.js';
import { startCapture } from '../../js/capture.mjs';
import { stopDate } from '../../js/clock.mjs';
import { portrait, settle } from '../../js/outcome.mjs';
import { randomSource } from '../../js/random.mjs';

const ROUNDS = 600;
const NOW = Date.UTC(2026, 11, 3, 4, 5, 6, 700);
const NOW_SECONDS = Math.floor(NOW / 1000);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const RANDOM = /^[\w-]{43}$/;
const VERIFIER = 'cli-verifier-é';

const fromApi = createRequire(path.join(process.cwd(), 'package.json'));
const common = path.resolve(path.dirname(fromApi.resolve('@common/server/jwt')), '..');
const { JwtRepository: OriginalJwt } = await import(`@ts-original${common}/jwt/jwt.repository.js`);
const { JWT_PRIVATE_KEY: es256PrivateKey, JWT_HYBRID_PRIVATE_KEY: hybridPrivateKey } = process.env;

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const payloadOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
const sha256 = (value) => createHash('sha256').update(value).digest('base64url');

/** A token with a valid signature of any claims, as an old release or another service with the key could make. */
const forge = (claims, header = { alg: 'ES256', typ: 'JWT' }) => {
  const input = `${encode(header)}.${encode(claims)}`;
  const signature = sign('sha256', Buffer.from(input), { key: es256PrivateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${signature.toString('base64url')}`;
};

let capture;

beforeAll(async () => {
  stopDate(NOW);
  capture = await startCapture();
  // openid-client looks for the `TypeError` of `fetch`, which belongs to another realm under Jest.
  const isTypeError = (value) => types.isNativeError(value) && value.name === 'TypeError';
  Object.defineProperty(TypeError, Symbol.hasInstance, { value: isTypeError, configurable: true });
  Object.assign(env, { NODE_ENV: 'development' });
  Object.assign(adminEnv, {
    OIDC_ADMIN_ISSUER: new URL(capture.origin),
    OIDC_ADMIN_CLIENT_ID: 'admin',
    OIDC_ADMIN_CLIENT_SECRET: 'secret',
    OIDC_ADMIN_REQUIRE_PKCE: true,
    OIDC_ADMIN_REDIRECT_URI: 'http://localhost:1/api/auth/oidc/callback',
    OIDC_ADMIN_LOGOUT_REDIRECT_URI: 'http://localhost:1/bye',
  });
});

afterAll(async () => {
  delete TypeError[Symbol.hasInstance];
  await capture.close();
  jest.useRealTimers();
});

const issuerAnswers =
  ({ pick, partial, next }) =>
  (request) => {
    const { origin } = capture;
    const [route] = request.url.split('?');
    if (route.startsWith('/.well-known')) {
      return {
        body: {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          userinfo_endpoint: `${origin}/me`,
          code_challenge_methods_supported: ['S256'],
          ...(next() < 0.7 && { end_session_endpoint: `${origin}/end?a=b` }),
        },
      };
    }
    if (route === '/token') {
      const defaults = { iss: origin, aud: 'admin', sub: 's1', iat: NOW_SECONDS, exp: NOW_SECONDS + 60 };
      const hostile = pick([
        { aud: 'other' },
        { iss: 'https://evil.example' },
        { exp: 1 },
        { sub: 5 },
        { nonce: 'n' },
        { sub: '' },
      ]);
      const claims = {
        ...defaults,
        ...partial({ email: 'a@futo.org', name: 'Ada' }, 0.5),
        ...(next() < 0.2 && hostile),
      };
      const idToken = `${encode({ alg: pick(['RS256', 'RS256', 'RS256', 'none']) })}.${encode(claims)}.AAAA`;
      const granted = { access_token: pick(['at', 'at é', 'a;b=c']), token_type: 'Bearer' };
      return pick([
        ...Array.from({ length: 6 }, () => ({ body: { ...granted, id_token: idToken } })),
        { body: granted },
        { status: 400, body: { error: 'invalid_grant' } },
        { status: 500, body: '<html>' },
        'drop',
      ]);
    }
    return pick([
      ...Array.from({ length: 6 }, () => ({
        body: { sub: 's1', ...partial({ email: pick(['a@futo.org', '', null]), name: pick(['Ada', '', null]) }, 0.3) },
      })),
      { body: { sub: 'another' } },
      { body: 'nope' },
      { status: 401, body: { error: 'invalid_token' } },
      { status: 401, headers: { 'www-authenticate': 'Bearer error="invalid_token"' }, body: {} },
      { status: 403, body: {} },
      { status: 503, body: '' },
      'drop',
    ]);
  };

const cookieHeader = (cookies) =>
  Object.entries(cookies)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('; ');

const describeRedirect = ({ redirectTo, state, codeVerifier }, given) => {
  const url = new URL(redirectTo);
  expect(url.searchParams.get('state')).toBe(state);
  if (!given.state) {
    expect(state).toMatch(RANDOM);
    url.searchParams.set('state', 'random');
  }
  if (!given.challenge) {
    expect(url.searchParams.get('code_challenge')).toBe(sha256(codeVerifier));
    url.searchParams.set('code_challenge', 'random');
  }
  return [url.href, given.state ? state : 'random', given.challenge ? codeVerifier : 'random'];
};

const hostileTokens = ({ pick, next }, { cli, code }) => {
  const seconds = Math.floor(Date.now() / 1000);
  const claims = { sub: 's1', iat: seconds, exp: seconds + 60, aud: 'yucca-admin-cli' };
  const [header, payload, signature] = cli.split('.');
  return pick([
    ...[cli, cli, cli, code],
    `${header}.${encode({ ...payloadOf(cli), sub: 'root' })}.${signature}`,
    `${encode({ alg: 'none', typ: 'JWT' })}.${payload}.`,
    `${encode({ alg: 'none', typ: 'JWT' })}.${payload}.AAAA`,
    ...[`${cli} `, ` ${cli}`, `${cli}\u2028`, `${header}.${payload}`, 'x', '.', '..'],
    ...[
      forge(claims),
      forge(claims, { alg: 'HS256' }),
      forge({ ...claims, aud: [pick(['yucca-admin-cli', 'x']), 'y'] }),
    ],
    ...[
      forge({ ...claims, exp: seconds }),
      forge({ ...claims, exp: `${seconds + 60}` }),
      forge({ ...claims, exp: null }),
    ],
    ...[forge({ ...claims, nbf: seconds + 1 }), forge({ ...claims, aud: undefined }), forge([claims]), forge('text')],
    cli.slice(0, Math.floor(next() * cli.length)),
  ]);
};

const program = async (Service, Oidc, Jwt, seed) => {
  jest.setSystemTime(NOW);
  capture.requests.length = 0;
  capture.respond = issuerAnswers(randomSource(seed + 1_000_000));
  const random = randomSource(seed);
  const { next, pick } = random;
  const contexts = [];
  const seen = [];
  const note = async (name, work) => {
    const outcome = await settle(work);
    // openid-client does not export every class, and what a cause holds is compared in oidc.spec.mjs.
    if (outcome.thrown) {
      const { name: thrown, message, own } = outcome.thrown;
      outcome.thrown = { thrown, message, status: own.status, response: own.response };
    }
    seen.push([name, outcome]);
    return outcome.returned;
  };
  const oidc = new Oidc();
  await oidc.onModuleInit();
  const keys = pick([{ es256PrivateKey }, { es256PrivateKey, hybridPrivateKey }]);
  const jwt = new Jwt({ ...keys, expiresIn: pick(['24h', '1s', 90]) });
  const service = new Service(oidc, jwt, { assignContext: (context) => void contexts.push(portrait(context)) });

  const given = { state: pick([undefined, 'S'.repeat(20)]), challenge: pick([undefined, undefined, sha256('v')]) };
  let login;
  await note('authorize', async () => {
    login = await service.oidcAuthorize(given.challenge, given.state);
    return describeRedirect(login, given);
  });
  const { state } = login;
  const codeVerifier = login.codeVerifier ?? 'undefined';
  const attack =
    next() < 0.35 ? pick(['state', 'cookie', 'no state', 'no verifier', 'issuer', 'repeated', 'path']) : '';
  const query = new URLSearchParams({ code: 'C +1', state: attack === 'state' ? 'forged' : state });
  if (attack === 'issuer') {
    query.set('iss', 'https://evil.example');
  }
  if (attack === 'repeated') {
    query.append('state', 'forged');
  }
  const route =
    attack === 'path' ? pick(['//evil.example/x', '@evil.example/', '/\\evil', '/a/../b']) : '/api/auth/oidc/callback';
  const cookies = {
    'yucca-admin-oidc-state': attack === 'cookie' ? 'forged' : attack === 'no state' ? undefined : state,
    'yucca-admin-oidc-code-verifier': attack === 'no verifier' ? pick([undefined, '']) : codeVerifier,
  };
  const session = await note('callback', () =>
    service.oidcCallback({ originalUrl: `${route}?${query}`, headers: { cookie: cookieHeader(cookies) } }),
  );

  const sub = session?.sub ?? 's1';
  const access = {
    'yucca-admin-sub': next() < 0.9 ? sub : pick(['another', 'root', '']),
    'yucca-admin-access-token': session?.accessToken ?? pick(['at', '', undefined]),
  };
  for (let visit = 0; visit < 2; visit++) {
    await note('authenticate', () => service.authenticate({ cookie: cookieHeader(access) }));
  }

  const { port, codeChallenge } = service.parseCliLoginParams('8123', 'S'.repeat(16), sha256(VERIFIER));
  const code = service.mintCliCode(sub, codeChallenge);
  seen.push(['code', port, payloadOf(code)]);
  jest.setSystemTime(Date.now() + pick([0, 0, 0, MINUTE - 701, MINUTE - 700, MINUTE]));
  const token = await note('cli token', async () => {
    const { accessToken, ...rest } = service.cliToken(
      next() < 0.85 ? code : hostileTokens(random, { cli: jwt.sign({ sub }, { audience: 'yucca-admin-cli' }), code }),
      next() < 0.85 ? VERIFIER : pick(['', 'x', codeChallenge]),
    );
    return { ...rest, payload: payloadOf(accessToken), accessToken };
  });
  if (token) {
    const cli = token.accessToken;
    token.accessToken = 'compared by its payload';
    for (let visit = 0; visit < 4; visit++) {
      const scheme = pick(['Bearer ', 'Bearer ', 'bearer ', 'Bearer  ', 'Basic ', 'Bearer\t']);
      const bearer = hostileTokens(random, { cli, code });
      const parts = pick([{}, { cookie: cookieHeader(access) }]);
      await note('cli request', () => service.authenticate({ ...parts, authorization: `${scheme}${bearer}` }));
      jest.setSystemTime(Date.now() + pick([0, 0, 299, 300, DAY]));
    }
  }
  await note('logout', () => service.logout());

  const written = JSON.stringify([seen, contexts, capture.requests]);
  const hidden = [login.codeVerifier, given.state ? undefined : state].filter(Boolean);
  return hidden.reduce((text, secret) => text.replaceAll(secret, 'random'), written);
};

describe('the sign-in of staff on its repositories', () => {
  it('is not the original', () => {
    expect(AuthService).not.toBe(OriginalAuth);
    expect(AdminOidcRepository).not.toBe(OriginalOidc);
  });

  it(`answers, asks and logs like the original in ${ROUNDS} random visits`, async () => {
    const seen = new Set();
    for (let seed = 0; seed < ROUNDS; seed++) {
      const expected = await program(OriginalAuth, OriginalOidc, OriginalJwt, seed);
      const actual = await program(AuthService, AdminOidcRepository, ResticJwtRepository, seed);
      expect([seed, JSON.parse(actual)]).toStrictEqual([seed, JSON.parse(expected)]);
      expect(actual).toBe(expected);
      for (const [name, outcome] of JSON.parse(expected)[0]) {
        seen.add(`${name}: ${outcome.thrown?.message ?? 'returned'}`);
      }
    }
    const reached = [
      'callback: returned',
      'callback: missing expectedState',
      'callback: missing codeVerifier',
      'callback: no id token received',
      'authenticate: returned',
      'authenticate: Missing yucca-admin-sub cookie',
      'authenticate: Missing yucca-admin-access-token cookie',
      'authenticate: Missing user info',
      'cli token: returned',
      'cli token: Invalid or expired CLI login code',
      'cli token: code_verifier does not match code_challenge',
      'cli request: returned',
      'cli request: Invalid CLI session token',
      'logout: returned',
    ];
    expect(reached.filter((outcome) => !seen.has(outcome))).toEqual([]);
  }, 300_000);
});
