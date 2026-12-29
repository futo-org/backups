import { AuthService as Original, clientInfo as originalClientInfo } from '@oracle/services/api/auth.service.ts';
import { createRequire } from 'node:module';
import { AuthService, clientInfo } from 'src/services/api/auth.service.js';
import { stopDate } from '../../js/clock.mjs';
import {
  compareServices,
  DATES,
  EMAILS,
  failing,
  IDS,
  immediate,
  logger,
  TEXTS,
  unreliable,
  userOf,
  withoutTrailingUndefined,
} from './harness.mjs';

const { lastValueFrom, toArray } = createRequire(import.meta.url)('rxjs');

const NOW = Date.UTC(2026, 6, 31, 12, 34, 56, 789);
const RANDOM_TOKEN = /^[\w-]{43}$/;
const AGENTS = [undefined, '', 'Firefox', 'x'.repeat(512), `${'x'.repeat(510)}\u{1F600}y`, 'é'.repeat(600)];
const DEVICE_STATUSES = ['pending', 'slow_down', 'expired', 'denied', 'complete', 'complete', 'complete', 'complete'];

beforeAll(() => stopDate(NOW));

/** The same class, with every event of its observables as the result. */
const collected = (Service) => {
  class Collected extends Service {}
  for (const name of Object.getOwnPropertyNames(Service.prototype)) {
    if (name !== 'constructor') {
      const method = Service.prototype[name];
      Collected.prototype[name] = name.endsWith('Observable')
        ? function (...parameters) {
            return lastValueFrom(method.apply(this, parameters).pipe(toArray()));
          }
        : method;
    }
  }
  return Collected;
};

// Each side draws its own PKCE verifiers. What is stored has to be what the provider gets.
const withoutVerifiers = (seen) => {
  const known = [];
  const replace = (value) => {
    if (typeof value === 'string' && RANDOM_TOKEN.test(value)) {
      const index = known.includes(value) ? known.indexOf(value) : known.push(value) - 1;
      return `verifier ${index}`;
    }
    if (Array.isArray(value)) {
      return value.map((item) => replace(item));
    }
    return value?.constructor === Object
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replace(item)]))
      : value;
  };
  return replace(seen);
};

// The identity of a session has the keys in the order of its row, that of a token in the order of the DTO. The port
// has one type for both; `GET /auth` sends the order of the DTO either way.
const inKeyOrder = ({ returned, ...outcome }) =>
  returned
    ? { returned: Object.fromEntries(Object.entries(returned).sort(([left], [right]) => (left < right ? -1 : 1))) }
    : outcome;

const normalize = (seen, method) => {
  const { outcome, log } = withoutVerifiers(withoutTrailingUndefined(seen));
  return { outcome: method === 'authenticate' ? inKeyOrder(outcome) : outcome, log };
};

const cookiesOf = ({ next, pick }, cookies) => {
  const pairs = Object.entries(cookies).filter(([, value]) => value !== undefined);
  const noise = () =>
    pick(['a=b', 'flag', '=', 'x=%zz', ' ', 'yucca-access-token', 'yucca-access-token2=no', '__proto__=1']);
  const parts = pairs.flatMap(([name, value]) => [
    ...(next() < 0.2 ? [noise()] : []),
    `${pick(['', '', ' ', '\t'])}yucca-${name}${pick(['', '', ' '])}=${pick(['', '', ' '])}${value}${pick(['', ' '])}`,
    ...(next() < 0.05 ? [`yucca-${name}=again`] : []),
  ]);
  return parts.join(pick(['; ', ';']));
};

const headersOf = (random, cookies) => {
  const { next, pick, partial } = random;
  const headers = { 'user-agent': pick(AGENTS), cookie: cookiesOf(random, cookies), accept: '*/*' };
  return next() < 0.95 ? headers : partial(headers, 0.5);
};

const usually = ({ next, pick }, value, others, chance = 0.92) => (next() < chance ? value : pick(others));

describe('AuthService', () => {
  it('finds the client like the original', () => {
    expect(clientInfo).not.toBe(originalClientInfo);
    for (const agent of AGENTS) {
      for (const ip of [null, '', '::1']) {
        for (const headers of [{ 'user-agent': agent }, {}]) {
          expect(clientInfo(headers, ip)).toStrictEqual(originalClientInfo(headers, ip));
        }
      }
    }
  });

  compareServices(
    'AuthService',
    collected(Original),
    collected(AuthService),
    (random, method) => {
      const { pick, list, next, partial } = random;
      const often = (value, ...others) => usually(random, value, others);
      const auth = userOf(random);
      const seenAt = () => pick([null, new Date(NOW - 300_001), new Date(NOW - 300_000), new Date(NOW), ...DATES]);
      const overrides = () =>
        list(3, () => ({ flag: pick(['connection-restic', 'families', 'gone']), value: next() < 0.6 }));
      const groups = () => list(2, () => ({ stage: pick([null, 'alpha', 'beta']), flags: pick([[], ['bit-units']]) }));
      const known = () => ({ id: pick(IDS), disabled: next() < 0.1 });
      const isKnown = next() < 0.4;
      const connection = () => ({
        id: pick([...IDS, 'connection']),
        userId: next() < 0.9 ? auth.id : 'other',
        type: 'immich',
        name: pick(TEXTS),
        createdAt: pick(DATES),
        lastSeenAt: null,
        clientName: 'x',
      });
      const claims = {
        sub: pick(['sub-1', 'sub "2"', '']),
        ...partial(
          {
            name: pick([...TEXTS, ' ', 7, null]),
            given_name: pick([...TEXTS, 'Ada', null]),
            family_name: pick([...TEXTS, 'Lovelace', 5]),
            email: often(pick(EMAILS), undefined, null, 5),
            auth_time: often(Math.floor(NOW / 1000), 0, undefined, 1, Math.floor(NOW / 1000) - 1),
            nested: { deep: [null, 1] },
          },
          0.07,
        ),
      };
      const given = often(claims, undefined);
      const ticket = () => ({
        id: pick(IDS),
        token: 'token',
        oidcState: 'state',
        oidcCodeVerifier: pick(TEXTS),
        userId: pick(IDS),
        repositoryId: pick([null, ...IDS]),
        action: pick(['repository.delete', 'repository.disable-worm', 'connection.delete']),
        validAt: null,
        expiresAt: pick(DATES),
        consumedAt: null,
        createdAt: new Date(NOW - pick([0, 1, 789, 790])),
        connectionId: null,
      });
      const boundTo = pick([null, 'connection', '']);
      const active = () => ({
        id: pick(IDS),
        action: 'repository.delete',
        repositoryId: pick([null, ...IDS]),
        repositoryName: pick([null, ...TEXTS]),
        connectionId: boundTo,
        connectionName: pick([null, ...TEXTS]),
        connectionSizeBytes: pick([null, '0', '9007199254740993', '12', 7]),
        connectionRepositoryCount: pick([null, '0', '3']),
        metrics: { sizeBytes: 5, lastBackup: pick([null, '2026-01-01T00:00:00.123456+00:00']) },
        meter: { sizeBytes: 0, objectCount: 0, lastUpdated: null },
      });
      const sessionUser = () => ({
        id: pick(IDS),
        sub: pick(TEXTS),
        name: pick(TEXTS),
        email: pick(EMAILS),
        sessionId: pick(IDS),
        connectionId: pick([null, '', ...IDS]),
        sessionLastSeenAt: seenAt(),
        sessionLastSeenIp: pick([null, '', '::1', '10.0.0.1']),
        connectionLastSeenAt: seenAt(),
        featureOverrides: overrides(),
        testingGroups: groups(),
      });
      const allowlisted = () => ({
        id: pick(IDS),
        email: pick(EMAILS),
        inviteCode: 'CODE',
        invited: next() < 0.6,
        inviteUsed: next() < 0.4,
        inviteUsedAt: null,
        createdAt: pick(DATES),
        inviteEmailSentAt: null,
        discordUserId: null,
        batchId: null,
        discordUsername: null,
      });
      const linkRequest = () => ({
        id: pick(IDS),
        code: 'code',
        discordUserId: pick(IDS),
        discordUsername: pick(TEXTS),
        expiresAt: pick(DATES),
        createdAt: pick(DATES),
        allowlistId: pick([null, '', 'entry', 'entry']),
        usedAt: null,
      });
      const familyInvite = () => ({
        id: pick(IDS),
        billingAccountId: 'family',
        email: pick(EMAILS),
        expiresAt: pick(DATES),
        ownerName: 'Bob',
      });
      const registersTwice = next() < 0.1;
      const hasFailedLogin = next() < 0.08;
      const stores = {
        logger: logger(),
        oidc: {
          logout: immediate(pick([undefined, new URL('https://idp.example/end?x=1')])),
          authorize: {
            redirectTo: new URL('https://idp.example/authorize?a=b c'),
            state: pick(TEXTS),
            codeVerifier: pick([undefined, 'verifier']),
          },
          authorizeTicket: { redirectTo: new URL('https://idp.example/ticket') },
          callback: given,
          callbackTicket: { claims: given, accessToken: 'idp token' },
          revoke: next() < 0.8 ? undefined : failing(new TypeError('revocation failed')),
          initiateDeviceCode: {
            device_code: 'device',
            user_code: 'AB-CD',
            verification_uri: 'https://idp.example/device',
            ...partial(
              { verification_uri_complete: 'https://idp.example/device?c', interval: pick([5, undefined]) },
              0.4,
            ),
            expires_in: 600,
          },
          pollDeviceCode: () => {
            const status = pick(DEVICE_STATUSES);
            return status === 'complete' ? { status, claims: given } : { status };
          },
          deviceFlow: () => ({
            userCode: 'AB-CD',
            verificationUri: pick(TEXTS),
            claims: hasFailedLogin ? Promise.reject(new RangeError('denied')) : Promise.resolve(given),
          }),
        },
        user: {
          getByAccessToken: next() < 0.92 ? sessionUser() : undefined,
          getBySub: () => (isKnown ? known() : undefined),
          update: { id: '1' },
          create: ({ sub, name, email }) => ({
            ...{ id: pick(IDS), sub, name, email, disabled: false },
            ...{ createdAt: pick(DATES), deletionRequestedAt: pick([null, ...DATES]) },
          }),
          getFeatureOverrides: overrides(),
          getTestingGroupScopes: groups(),
          async withRegistration(_sub, register) {
            const { user, allowlist, inviteCode, discord, billingAccount } = this;
            const repositories = { user, allowlist, inviteCode, discord, billingAccount };
            if (registersTwice) {
              await register(repositories);
            }
            return register(repositories);
          },
        },
        crypto: {
          randomHex: immediate((bytes) => 'ab'.repeat(bytes)),
          sha256Hex: immediate((value) => `sha256 of ${value}`),
        },
        session: { create: { id: 'session', userId: '1' }, delete: undefined, touch: undefined },
        wideContext: {
          addContext: immediate(undefined),
          assignContext: immediate(undefined),
          setErrorCause: immediate(undefined),
        },
        connection: {
          touchLastSeen: undefined,
          getById: next() < 0.95 ? connection() : undefined,
          hasWriteOnceRepositories: next() < 0.15,
          getOrCreateDefault: connection(),
          getByUserTypeClientName: next() < 0.5 ? connection() : undefined,
          create: connection(),
        },
        ticket: {
          create: ticket(),
          getPending: next() < 0.95 ? ticket() : undefined,
          getActive: next() < 0.9 ? active() : undefined,
          activate: ticket(),
          spend: next() < 0.8 ? ticket() : undefined,
        },
        repository: {
          find: next() < 0.95 ? { id: '1', userId: next() < 0.9 ? auth.id : 'other', name: 'x' } : undefined,
        },
        apiTokens: { authenticate: userOf(random) },
      };
      const registration = {
        allowlist: {
          getByEmail: () => (next() < 0.5 ? allowlisted() : undefined),
          markUsed: () => pick([undefined, { id: '1' }]),
          consumeInviteCode: () => pick([undefined, undefined, { id: '1' }]),
        },
        inviteCode: { claim: () => pick([undefined, 'code id', '']), recordRedemption: undefined },
        discord: { consumeInviteRequest: () => pick([undefined, linkRequest()]), linkDirect: { id: '1' } },
        billingAccount: {
          getPendingInviteByTokenHash: () => pick([undefined, familyInvite()]),
          markInviteAccepted: undefined,
          moveMember: undefined,
          getOrCreateMembership: { billingAccountId: 'own', ownerId: '1' },
        },
      };
      const all = unreliable(random, { ...stores, ...registration }, 0.02);
      const entries = Object.entries(all.dependencies);
      const dependencies = Object.fromEntries(entries.filter(([name]) => Object.hasOwn(stores, name)));
      const others = Object.fromEntries(entries.filter(([name]) => Object.hasOwn(registration, name)));
      others.browser = { prompt: immediate(undefined) };

      const invites = {
        'invite-code': pick([undefined, undefined, '', ' code ', 'ßcode', '%20x']),
        'discord-invite': pick([undefined, undefined, '', 'discord']),
        'family-invite': pick([undefined, undefined, '', 'family']),
      };
      const login = headersOf(random, {
        'oidc-state': often('state', undefined, '', '%zz'),
        'oidc-code-verifier': often('verifier', undefined, ''),
        'redirect-path': pick([undefined, '/x', '%2Fdash%3Fa', '//evil', 'https://evil.example', '']),
        ...invites,
      });
      const callbackQuery = often(
        'state=state&code=code',
        ...['state=other&code=code', 'code=code', 'state=state', 'state=state&code=', 'state=%7Aa&code=1'],
        ...['error=denied', 'error=&error_description=a+b%20c', 'error=x&error_description='],
      );
      const session = headersOf(random, { 'access-token': often('secret', '', undefined, '%C3%A9') });
      const authorization = pick([
        ...[undefined, undefined, undefined, 'Bearer fbt_secret', 'bearer  \t fbt_x', 'BEARER other', 'Bearer', ''],
        ...[
          'Bearerfbt_x',
          'Bearer fbt_x y',
          'Bearer fbt_x ',
          'Bearer\u00A0fbt_x',
          ' Bearer fbt_x',
          'Bearer fbt_\u{1F600}',
        ],
      ]);
      const ip = pick([undefined, null, '', '::1', '10.0.0.1']);
      const client = pick([undefined, { ip: pick([null, '', '::1']), userAgent: pick([null, 'Firefox']) }]);
      const bound = headersOf(random, { 'ticket-token': often('ticket', undefined, '', '%zz') });
      const type = pick([undefined, '', 'immich', 'immich', 'restic', 'restic', 'standalone', 'unknown']);
      const name = pick([undefined, '', ' ', ' laptop ', 'Привет']);
      const parameters = {
        authenticate: [{ ...session, ...(authorization === undefined ? {} : { authorization }) }, ip],
        logout: [auth],
        oidcAuthorize: pick([[], ['challenge'], ['challenge', 'state'], [undefined, 'state'], ['', '']]),
        oidcCallback: [{ originalUrl: `/api/auth/oidc/callback?${callbackQuery}`, headers: login }, client],
        createTicket: [
          auth,
          pick([
            { action: 'repository.delete', repositoryId: '1' },
            { action: 'connection.delete', connectionId: '1' },
            { action: 'repository.disable-worm', repositoryId: pick(IDS), connectionId: pick([undefined, '2']) },
          ]),
        ],
        ticketCallback: [
          {
            originalUrl: `/api/auth/ticket/callback?${often('state=state&code=1', '', 'state=', 'error', 'error&error_description=no')}`,
            headers: bound,
          },
        ],
        getTicket: [pick(IDS), bound],
        spendTicket: [
          pick(['repository.delete', 'connection.delete']),
          pick([{ repositoryId: pick(IDS) }, { connectionId: pick(IDS) }]),
          pick(IDS),
          bound,
        ],
        getOrCreateUser: [
          claims,
          pick([undefined, '', ' ', ' code ', 'ßcode']),
          pick([undefined, '', 'discord']),
          pick([undefined, '', 'family']),
        ],
        oidcDeviceAuthorize: [],
        oidcDeviceToken: [{ deviceCode: 'device', connectionType: type, connectionName: name }, client],
        oidcDeviceIdentity: [{ deviceCode: 'device' }],
        oidcDeviceFlowIdentity: ({ browser }) => [(prompt) => browser.prompt(prompt)],
        oidcDeviceFlow: ({ browser }) => [(prompt) => browser.prompt(prompt), type, name],
        oidcDeviceFlowIdentityObservable: [],
        oidcDeviceFlowObservable: [type, name],
      };
      return { dependencies, others, delays: all.delays, parameters: parameters[method] };
    },
    {
      normalize,
      startsAt: NOW,
      reached: {
        authenticate: ['Missing yucca-access-token cookie', 'Invalid access token'],
        logout: ['Sign in to do this; an API token cannot'],
        oidcCallback: [
          ...[
            'OIDC error: denied',
            'OIDC error: a b c',
            'OIDC error: ',
            'missing expectedState',
            'missing codeVerifier',
          ],
          ...['state mismatch', 'missing code', 'no id token received', 'email is missing from claims'],
          'Account is disabled',
        ],
        createTicket: [
          'No repository with id 1',
          'No connection with id 1',
          'Connection holds write-only repositories; disable write-only on them first',
        ],
        ticketCallback: [
          ...['OIDC error: access denied', 'OIDC error: no', 'missing state', 'Confirmation flow has expired'],
          ...['no id token with auth_time received', 'Session is older than ticket'],
          'Signed in as a different account',
        ],
        getTicket: ['Confirmation flow has expired'],
        spendTicket: ["Action 'connection.delete' has not been confirmed"],
        getOrCreateUser: ['Account is disabled', 'email is missing from claims'],
        oidcDeviceFlowIdentity: ['no id token received', 'denied'],
        oidcDeviceFlow: [
          "Unknown connection type 'unknown'",
          "Feature 'connection-restic' is not enabled for this account",
        ],
      },
    },
  );

  it('starts a device flow when its observable is made, before anyone subscribes', async () => {
    for (const Service of [Original, AuthService]) {
      let flows = 0;
      const oidc = {
        deviceFlow: async () => {
          flows++;
          return { userCode: 'AB-CD', verificationUri: 'https://idp.example', claims: Promise.resolve(undefined) };
        },
      };
      const ignore = () => {};
      const context = { setErrorCause: ignore, assignContext: ignore, addContext: ignore };
      const nothing = {};
      const service = new Service(
        ...[{ error: ignore }, oidc, nothing, nothing, nothing, context, nothing, nothing, nothing, nothing],
      );
      const events = service.oidcDeviceFlowIdentityObservable();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(flows).toBe(1);
      await expect(lastValueFrom(events.pipe(toArray()))).resolves.toEqual([
        { data: { type: 'START', userCode: 'AB-CD', verificationUri: 'https://idp.example' } },
        { data: { type: 'FAILURE', reason: 'UNKNOWN' } },
      ]);
      expect(flows).toBe(1);
    }
  });

  it('compares random verifiers by where they appear', () => {
    const [one, another] = ['a'.repeat(43), 'b'.repeat(43)];
    expect(withoutVerifiers([one, another, one, 'x'])).toEqual(['verifier 0', 'verifier 1', 'verifier 0', 'x']);
  });
});
