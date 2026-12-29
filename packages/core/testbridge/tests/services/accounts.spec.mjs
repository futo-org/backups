import { adminEnv } from '@oracle/env.admin.ts';
import { env } from '@oracle/env.ts';
import { AuthService as OriginalAuth } from '@oracle/services/admin/auth.service.ts';
import { RepositoryService as OriginalRepositories } from '@oracle/services/admin/repository.service.ts';
import { TestingGroupService as OriginalTestingGroups } from '@oracle/services/admin/testingGroup.service.ts';
import { UserService as OriginalUsers } from '@oracle/services/admin/user.service.ts';
import { createHash } from 'node:crypto';
import { AuthService } from 'src/services/admin/auth.service.js';
import { RepositoryService } from 'src/services/admin/repository.service.js';
import { TestingGroupService } from 'src/services/admin/testingGroup.service.js';
import { UserService } from 'src/services/admin/user.service.js';
import { stopDate } from '../../js/clock.mjs';
import {
  authOf,
  compareServices,
  COUNTS,
  DATES,
  EMAILS,
  failing,
  IDS,
  immediate,
  inTurn,
  logger,
  NUMBERS,
  TEXTS,
  unreliable,
  withoutHash,
} from './harness.mjs';

const NOW = Date.UTC(2026, 6, 31, 12, 34, 56, 789);
const FLAGS = ['connection-restic', 'families', 'billing', 'unknown', '', 'toString', '__proto__'];
const VERIFIERS = ['a-verifier', '', 'é\u{1F600}'];
const SAFE = ['A'.repeat(16), 'a_-9'.repeat(32), 'aB3_'.repeat(8)];
const UNSAFE = ['A'.repeat(15), 'A'.repeat(129), `${'A'.repeat(20)}\n`, `${'A'.repeat(20)}+`, 'é'.repeat(20), ''];

const challengeOf = (verifier) => createHash('sha256').update(verifier).digest('base64url');

const listQuery = ({ pick, partial }, sorts) =>
  partial(
    {
      cursor: pick(IDS),
      limit: pick(['1', '100', '0', '', 'x', '101']),
      q: pick(['ada', '', '%_']),
      sort: pick(sorts),
      order: pick(['asc', 'desc']),
    },
    0.4,
  );

beforeAll(() => stopDate(NOW));

describe('admin services of accounts', () => {
  const cookieHeader = ({ next, pick }, names) => {
    const values = ['value', 'a%20b', '%E0%A4%A', '%', '', '"quoted"', 'a=b=c', '\u00E9'];
    const pairs = names.flatMap((name) => {
      const cookie = `${pick(['', ' ', '\t'])}${name}${pick(['', ' '])}=${pick(['', ' '])}${pick(values)}${pick(['', ' '])}`;
      return next() < 0.9 ? [cookie, ...(next() < 0.1 ? [`${name}=again`] : [])] : [];
    });
    return [...pairs, ...(next() < 0.3 ? ['flag', '=nameless', '__proto__=x', ''] : [])].join(pick([';', '; ']));
  };

  compareServices(
    'AuthService',
    OriginalAuth,
    AuthService,
    (random, method) => {
      const { next, pick, partial } = random;
      const headers = (names) =>
        partial(
          {
            cookie: pick([cookieHeader(random, names), cookieHeader(random, names), 'a', '', undefined]),
            ...(next() < 0.4 && {
              authorization: pick([
                'Bearer token',
                'bearer  spaced ',
                'BEARER é',
                'Bearer ',
                'Bearer',
                'Basic x',
                'Bearer a\nb',
                'Bearer a\u2029b',
                ' Bearer x',
                '',
                undefined,
              ]),
            }),
          },
          0.05,
        );
      const claims = () => ({
        sub: pick(IDS),
        ...partial({ email: pick(EMAILS), name: pick(TEXTS), groups: ['a', null], exp: 1 }, 0.3),
      });
      const verifier = pick(VERIFIERS);
      const code = { sub: pick(IDS), cnf: next() < 0.8 ? challengeOf(verifier) : pick(['x', undefined, null, 5]) };
      const verified = method === 'cliToken' ? code : { sub: pick(IDS), aud: 'x' };
      const jwt = {
        verify: immediate(next() < 0.15 ? failing(new TypeError('jwt expired')) : verified),
        sign: immediate(next() < 0.05 ? failing(new Error('no key')) : pick(['signed', ''])),
        decode: immediate({
          sub: 'x',
          exp: next() < 0.9 ? pick([0, 1_800_000_000, 1.5, -1]) : pick([undefined, 1e300]),
        }),
      };
      const { dependencies, delays } = unreliable(random, {
        oidc: {
          fetchUserInfo: next() < 0.85 ? claims() : pick([null, undefined]),
          logout: immediate(pick([new URL('https://idp.example/logout?a=b c'), undefined])),
          authorize: {
            redirectTo: new URL(`https://idp.example/authorize?x=${encodeURIComponent(pick(TEXTS))}`),
            state: pick(TEXTS),
            codeVerifier: pick([undefined, 'verifier', '']),
          },
          callback: {
            claims: (
              (given) => () =>
                given
            )(next() < 0.85 ? claims() : undefined),
            access_token: pick(TEXTS),
          },
        },
        jwt,
        wideContext: { assignContext: immediate(undefined) },
      });
      const query = pick([
        '?code=1&state=2',
        '?code=1&state=2',
        '?code=1&state=2',
        '?error=denied',
        '?error&error_description=not+allowed%21',
        '?error=a&error_description=',
        '',
        '#error=x',
        '?a=é&b=\u{1F600}',
      ]);
      const parameters = {
        authenticate: [headers(['yucca-admin-sub', 'yucca-admin-access-token'])],
        logout: [],
        oidcAuthorize: pick([[], [pick(TEXTS)], [pick(TEXTS), pick(TEXTS)], [undefined, pick(TEXTS)]]),
        oidcCallback: [
          {
            originalUrl: `${pick(['/api/auth/oidc/callback', '/api/auth/oidc/callback', '//evil', ''])}${query}`,
            headers: headers(['yucca-admin-oidc-state', 'yucca-admin-oidc-code-verifier']),
          },
        ],
        parseCliLoginParams: [
          next() < 0.7
            ? pick(['1024', '65535', '8123', ' 8123 ', '0x2000', '1e4', '8123.0'])
            : pick(['1023', '65536', '8123.5', '', undefined, 'NaN', '8,123', 'Infinity', '-8123']),
          next() < 0.8 ? pick(SAFE) : pick([...UNSAFE, undefined]),
          next() < 0.7 ? pick(SAFE) : pick([...UNSAFE, undefined]),
        ],
        mintCliCode: [pick(IDS), pick(SAFE)],
        cliToken: [pick(TEXTS), verifier],
      };
      return {
        dependencies,
        delays,
        parameters: parameters[method],
        prepare: () =>
          Object.assign(adminEnv, { OIDC_ADMIN_REDIRECT_URI: 'https://admin.example:8443/api/auth/oidc/callback?x#y' }),
      };
    },
    {
      reached: {
        authenticate: [
          'Missing yucca-admin-sub cookie',
          'Missing yucca-admin-access-token cookie',
          'Missing user info',
          'Invalid CLI session token',
        ],
        oidcCallback: [
          'OIDC error: true',
          'OIDC error: not allowed!',
          'OIDC error: ',
          'missing expectedState',
          'missing codeVerifier',
          'no id token received',
        ],
        parseCliLoginParams: [
          'port must be an integer in [1024, 65535]',
          'state must be 16-128 URL-safe base64 characters',
          'code_challenge must be 16-128 URL-safe base64 characters',
        ],
        cliToken: [
          'Invalid or expired CLI login code',
          'code_verifier does not match code_challenge',
          'Invalid time value',
        ],
      },
    },
  );

  compareServices(
    'UserService',
    OriginalUsers,
    UserService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const user = () => ({
        id: pick(IDS),
        sub: pick(TEXTS),
        name: pick(TEXTS),
        email: pick(EMAILS),
        disabled: next() < 0.3,
        createdAt: pick(DATES),
        deletionRequestedAt: pick([null, null, ...DATES]),
        extra: pick([undefined, null, { deep: 1 }]),
      });
      const link = () => ({
        id: pick(IDS),
        userId: pick(IDS),
        discordUserId: pick(IDS),
        discordUsername: pick(TEXTS),
        createdAt: pick(DATES),
        testerRoleGrantedAt: pick([null, ...DATES]),
        testerWelcomedAt: null,
      });
      const ownerId = pick(IDS);
      const membership = next() < 0.7 ? { billingAccountId: pick(IDS), ownerId } : undefined;
      const { dependencies, delays } = unreliable(random, {
        users: {
          list: { items: list(3, user), nextCursor: pick([null, 'next']) },
          get: inTurn([user(), user()]),
          update: undefined,
          hasRepositories: next() < 0.3,
          hasOpenBilling: next() < 0.3,
          delete: undefined,
          requestDeletion: undefined,
        },
        sessions: { deleteByUser: undefined },
        discordLinks: { getByUserId: pick([undefined, link(), link()]), link: link(), unlink: next() < 0.6 },
        billingAccounts: {
          getMembership: membership,
          getLatestWaitingDeparture: pick([
            undefined,
            { leftAt: null },
            { leftAt: new Date(NOW - 1) },
            { leftAt: DATES[1] },
          ]),
          getMembers: list(3, () => ({
            id: pick([ownerId, ...IDS]),
            name: pick(TEXTS),
            email: pick(EMAILS),
            joinedAt: pick(DATES),
            billableBytes: pick(COUNTS),
          })),
          getPendingInvites: list(3, () => ({
            id: pick(IDS),
            billingAccountId: pick(IDS),
            email: pick(EMAILS),
            tokenHash: 'SECRET',
            createdAt: pick(DATES),
            expiresAt: pick(DATES),
            acceptedAt: null,
            revokedAt: null,
          })),
          liftRejoinWait: next() < 0.7,
        },
        billingAdmin: { closeForAccountDeletion: undefined },
        clerk: { isConfigured: immediate(next() < 0.6), deleteUser: undefined },
      });
      const [auth, id] = [authOf(random), pick(IDS)];
      const parameters = {
        list: [listQuery(random, ['email', 'createdAt'])],
        get: [id],
        getFamily: [id],
        liftFamilyWait: [auth, id, { reason: pick(TEXTS) }],
        linkDiscord: [
          auth && id,
          { discordUserId: pick(IDS), ...partial({ discordUsername: pick([...TEXTS, undefined]) }, 0.4) },
        ],
        unlinkDiscord: [id],
        update: [id, partial({ disabled: pick([true, false, undefined]) }, 0.2)],
        delete: [id],
        deleteAccount: [auth, id, { reason: pick(TEXTS), deleteFromAuthProvider: next() < 0.6 }],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      reached: {
        liftFamilyWait: ['This user is not waiting to join a family'],
        unlinkDiscord: ['No discord link for user 1'],
        update: ['This account is being deleted'],
        delete: [
          'Cannot delete a user that still owns repositories',
          'Cannot delete a user with an open subscription or checkout',
        ],
        deleteAccount: ['CLERK_SECRET_KEY is not configured'],
      },
    },
  );

  compareServices(
    'RepositoryService',
    OriginalRepositories,
    RepositoryService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const metrics = () => ({ sizeBytes: pick([...COUNTS, null]), objectCount: pick(NUMBERS), at: pick(DATES) });
      const withOwner = () => ({
        id: pick([...IDS, 'a/b ?#', 'e2f8e3b0-0000-4000-8000-000000000001']),
        name: pick(TEXTS),
        worm: next() < 0.5,
        siteCode: 'eu',
        storageClusterCode: pick(['eu-1', '']),
        connectionId: pick(IDS),
        connectionType: pick(['restic', 'immich']),
        user: { id: pick(IDS), name: pick(TEXTS), email: pick(EMAILS), disabled: next() < 0.2 },
        metrics: pick([null, metrics()]),
        ...partial({ extra: pick([1, null]) }, 0.5),
      });
      const cluster = { code: pick(['eu-1', 'eu-2']), display_name: 'One', active: true };
      const site = {
        code: 'eu',
        display_name: 'Europe',
        description: '',
        rest_url: pick(['https://rest.example/base', 'http://u:p@localhost:3010', 'rest.example:80', 'nonsense']),
        default_cluster: cluster.code,
        clusters: [cluster],
      };
      const unreachable = () => failing(new Error('No such site'));
      const { dependencies, delays } = unreliable(random, {
        repositories: {
          list: { items: list(3, withOwner), nextCursor: pick([null, 'next']) },
          getWithOwner: withOwner(),
          create: { id: pick(IDS), userId: 'x', name: 'n' },
          update: undefined,
        },
        users: {
          getBySub: pick([undefined, { id: pick(IDS), sub: 'x' }]),
          create: { id: pick(IDS), sub: 'y' },
        },
        connections: { getOrCreateByType: { id: pick(IDS), userId: 'u', type: 'restic', name: 'n' } },
        resticJwt: {
          isConfigured: immediate(next() < 0.9),
          sign: immediate(next() < 0.05 ? unreachable() : pick(['a.b.c', 'é:@/', ''])),
        },
        topology: {
          getSite: immediate(next() < 0.05 ? unreachable() : site),
          getActiveCluster: immediate(next() < 0.05 ? unreachable() : cluster),
        },
      });
      const id = pick(IDS);
      const parameters = {
        list: [
          {
            ...listQuery(random, ['name', 'size', 'lastBackup']),
            ...partial(
              {
                userId: pick(IDS),
                connectionType: pick(['restic', 'immich', '']),
                siteCode: pick(['eu', '']),
                worm: pick(['true', 'false', '', undefined]),
                status: pick(['ok', 'failed', '']),
              },
              0.4,
            ),
          },
        ],
        get: [id],
        create: [
          {
            name: pick(TEXTS),
            ...partial(
              {
                site: pick(['eu', '', undefined]),
                userId: pick([...IDS, undefined]),
                connectionType: pick(['restic', 'immich', 'other', '', undefined]),
                worm: pick([true, false, undefined]),
              },
              0.25,
            ),
          },
        ],
        url: [id],
        update: [id, partial({ name: pick([...TEXTS, undefined]), worm: pick([true, false, undefined]) }, 0.3)],
        delete: [id],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      alwaysFails: ['delete'],
      reached: {
        delete: ['unimplemented - must talk to S3'],
        create: ['No such site'],
        url: ['RESTIC_JWT_HYBRID_PRIVATE_KEY or RESTIC_JWT_PRIVATE_KEY is not configured', 'Invalid URL'],
      },
    },
  );

  const withoutTokens = (seen) => {
    if (Array.isArray(seen)) {
      return seen.map((item) => withoutTokens(item));
    }
    if (seen?.constructor === Object) {
      return Object.fromEntries(
        Object.entries(seen).map(([key, item]) => [
          key,
          key === 'token' && /^[\w-]{24}$/.test(item) ? 'GENERATED' : withoutTokens(item),
        ]),
      );
    }
    return seen;
  };

  compareServices(
    'TestingGroupService',
    OriginalTestingGroups,
    TestingGroupService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const flags = () => (next() < 0.8 ? list(3, () => pick(['families', 'billing'])) : list(3, () => pick(FLAGS)));
      const group = (overrides = {}) => ({
        id: pick(IDS),
        name: pick(TEXTS),
        description: pick([null, ...TEXTS]),
        stage: pick([null, 'experimental', 'beta', 'ga']),
        flags: flags(),
        createdAt: pick(DATES),
        updatedAt: pick(DATES),
        discordTesterRole: next() < 0.5,
        ...partial({ extra: 1 }, 0.5),
        ...overrides,
      });
      const link = () => ({
        id: pick(IDS),
        testingGroupId: pick(IDS),
        label: pick([null, ...TEXTS]),
        token: pick(['t', 'a b+c&d=é/?#', '']),
        maxUses: pick([null, ...NUMBERS]),
        uses: pick(NUMBERS),
        expiresAt: pick([null, ...DATES]),
        revokedAt: pick([null, ...DATES]),
        createdBy: pick(TEXTS),
        createdAt: pick(DATES),
      });
      const isPresent = next() < 0.9;
      const present = (make) => (next() < 0.9 ? make() : undefined);
      const known = next() < 0.8 ? IDS : IDS.slice(2);
      const isAdding = method === 'addMembers';
      const { dependencies, delays } = unreliable(random, {
        testingGroups: {
          list: list(3, () => ({ ...group(), memberCount: pick(COUNTS) })),
          get: isPresent ? group() : undefined,
          listMembers: list(3, () => ({
            userId: pick(IDS),
            email: pick(EMAILS),
            name: pick(TEXTS),
            addedBy: pick(TEXTS),
            inviteLinkId: pick([null, ...IDS]),
            inviteLinkLabel: pick([null, ...TEXTS]),
            createdAt: pick(DATES),
          })),
          listLinks: list(3, link),
          create: (given) => group({ name: given.name }),
          update: (id, change) => present(() => group({ id, ...change })),
          countMembers: pick(NUMBERS),
          delete: isPresent,
          getUsers: (ids) =>
            ids
              .filter((id) => known.includes(id))
              .map((id, index) => ({ id, email: EMAILS[index % EMAILS.length], disabled: index === 2 })),
          addMembers: (id, userIds) => userIds.filter((_, index) => index !== 1),
          removeMember: next() < 0.8,
          createLink: link(),
          getLink: inTurn([present(link), present(link)]),
          revokeLink: undefined,
        },
        suppressions: {
          suppressedAmong: (emails) => new Set(emails.filter((_, index) => index % 3 === (isAdding ? 1 : 0))),
        },
        email: {
          isEnabled: immediate(next() < 0.85),
          sendBatch: (messages) =>
            messages.map(({ to }, index) => ({ to, errorCode: index === 1 ? 422 : 0, message: 'x' })),
        },
        logger: logger(),
        wideContext: { assignContext: immediate(undefined) },
      });
      const [auth, id] = [authOf(random), pick(IDS)];
      const description = () => pick([null, undefined, ...TEXTS, '  padded\u00A0', ' \n']);
      const names = [' New ', 'x', '\uFEFFx\u2003', ''];
      const parameters = {
        list: [],
        get: [id],
        create: [
          auth,
          {
            name: pick(names),
            ...partial(
              {
                description: description(),
                discordTesterRole: pick([true, false, undefined]),
                stage: pick([null, undefined, 'beta', 'experimental']),
                flags: pick([flags(), flags(), undefined]),
              },
              0.2,
            ),
          },
        ],
        update: [
          auth,
          id,
          partial(
            {
              name: pick([...names, undefined]),
              description: description(),
              discordTesterRole: pick([true, false, undefined]),
              stage: pick([null, undefined, 'beta']),
              flags: pick([flags(), undefined]),
            },
            0.4,
          ),
        ],
        delete: [auth, id],
        addMembers: [auth, id, { userIds: list(6, () => pick(IDS)), notify: next() < 0.8 }],
        removeMember: [auth, id, pick(IDS)],
        createInviteLink: [
          auth,
          id,
          partial(
            {
              label: pick([undefined, null, ' x ', '', '  ']),
              maxUses: pick([null, undefined, 5]),
              expiresAt: pick([null, undefined, ...DATES]),
            },
            0.3,
          ),
        ],
        revokeInviteLink: [id, pick(IDS)],
      };
      return {
        dependencies,
        delays,
        parameters: parameters[method],
        prepare: () => Object.assign(env, { WEB_BASE_URL: 'https://web.example/base/' }),
      };
    },
    {
      normalize: (seen) => withoutTokens(withoutHash(seen)),
      reached: {
        get: ['No testing group with id 1'],
        create: [
          'A testing group with this name already exists',
          /^Unknown feature flags: unknown/,
          'A testing group needs a stage or at least one feature flag',
        ],
        update: ['A testing group needs a stage or at least one feature flag', 'No testing group with id 1'],
        delete: ['No testing group with id 2'],
        addMembers: ['Unknown users: 1, 2', 'No testing group with id 1'],
        removeMember: [/^User . is not in this testing group/],
        revokeInviteLink: [
          'No invite link with id 1 in this testing group',
          "Cannot read properties of undefined (reading 'token')",
        ],
      },
    },
  );
});
