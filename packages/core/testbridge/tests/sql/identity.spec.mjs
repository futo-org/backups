import { ApiTokenRepository as OriginalApiTokens } from '@oracle/repositories/apiToken.repository.ts';
import { BetaInvitesRepository as OriginalBetaInvites } from '@oracle/repositories/betaInvites.repository.ts';
import { FeatureFlagRepository as OriginalFeatureFlags } from '@oracle/repositories/featureFlag.repository.ts';
import { InviteCodeRepository as OriginalInviteCodes } from '@oracle/repositories/inviteCode.repository.ts';
import { SessionRepository as OriginalSessions } from '@oracle/repositories/session.repository.ts';
import { SettingsRepository as OriginalSettings } from '@oracle/repositories/settings.repository.ts';
import { TestingGroupRepository as OriginalTestingGroups } from '@oracle/repositories/testingGroup.repository.ts';
import { TicketRepository as OriginalTickets } from '@oracle/repositories/ticket.repository.ts';
import { UserRepository as OriginalUsers } from '@oracle/repositories/user.repository.ts';
import { UserAllowlistRepository as OriginalAllowlist } from '@oracle/repositories/userAllowlist.repository.ts';
import { ApiTokenRepository } from 'src/repositories/apiToken.repository.js';
import { BetaInvitesRepository } from 'src/repositories/betaInvites.repository.js';
import { FeatureFlagRepository } from 'src/repositories/featureFlag.repository.js';
import { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { SettingsRepository } from 'src/repositories/settings.repository.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';
import { TicketRepository } from 'src/repositories/ticket.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';
import { compareRepositories } from '../../js/differential.mjs';
import { recordingDatabase } from '../../js/recording.mjs';

const at = new Date(1000);
const later = new Date(Date.UTC(2026, 1, 28, 5, 6, 7, 89));

const byStatement = (name, answers) =>
  Object.defineProperty((sql) => answers.find(([part]) => sql.includes(part))?.[1] ?? [], 'name', { value: name });

const databaseError = (code) => Object.assign(new Error(`refused with ${code}`), { code, constraint_name: 'key' });

const throwing = (code) => {
  const refuse = () => {
    throw databaseError(code);
  };
  return Object.defineProperty(refuse, 'name', { value: `error ${code}` });
};

const user = {
  id: 'u1',
  sub: 'sub-1',
  name: 'Ada',
  email: 'ada@futo.org',
  disabled: false,
  createdAt: at,
  deletionRequestedAt: null,
};

const users = ['u1', 'u2', 'u3'].map((id) => ({ ...user, id }));

const scopes = [
  { stage: null, flags: ['billing', 'a"b'] },
  { stage: 'beta', flags: [] },
];

const authenticated = {
  id: 'u1',
  sub: 'sub-1',
  name: 'Ada',
  email: 'ada@futo.org',
  sessionId: 's1',
  connectionId: null,
  sessionLastSeenAt: null,
  sessionLastSeenIp: null,
  connectionLastSeenAt: null,
  featureOverrides: [
    { flag: 'billing', value: true },
    { flag: 'unknown', value: false },
  ],
  testingGroups: scopes,
};

const audit = {
  action: 'account.delete',
  userId: 'u1',
  detail: {
    staffSub: 'staff',
    reason: 'asked "nicely"',
    user: { id: 'u1', email: null },
    deleteFromAuthProvider: true,
  },
};

const register = async ({ user: repository, allowlist, inviteCode, discord, billingAccount }) => {
  await repository.getBySub('sub-1');
  await allowlist.getByEmail('ada@futo.org');
  await inviteCode.claim('CODE');
  await discord.getRequestByCode('code');
  await billingAccount.lockUser('u1');
  return { id: 'u1', disabled: false, joinedFamily: true, email: 'ada@futo.org' };
};

const refuseRegistration = () => {
  throw new TypeError('no registration');
};

compareRepositories({
  Original: OriginalUsers,
  Ported: UserRepository,
  rows: users,
  rowsOf: {
    getById: [{ id: 'u1', sub: 'sub-1', name: 'Ada', email: 'ada@futo.org', disabled: true }],
    stats: [{ total: '9007199254740993', disabled: '1', createdLastWeek: '0', createdLastMonth: '2' }],
    getBySub: [{ id: 'u1', disabled: false }],
    getByAccessToken: [
      { ...authenticated, sessionLastSeenAt: at, sessionLastSeenIp: '::1', connectionLastSeenAt: later },
      authenticated,
    ],
    getFeatureOverrides: authenticated.featureOverrides,
    getTestingGroupScopes: scopes,
    getAllSubs: [{ sub: 'b' }, { sub: 'a' }],
    getDueForDeletion: [{ id: 'u2' }, { id: 'u1' }],
    update: [{ id: 'u1' }],
  },
  answers: {
    getByAccessToken: [
      Object.defineProperty(() => [{ ...authenticated, featureOverrides: [], testingGroups: [] }], 'name', {
        value: 'nothing granted',
      }),
    ],
    create: [throwing('23505')],
    deleteAccount: [throwing('23503')],
    delete: [throwing('23503')],
    requestDeletion: [throwing('22P02')],
    withRegistration: [throwing('40P01'), throwing('23505')],
    withTransaction: [throwing('40P01')],
  },
  cases: {
    withRegistration: [
      ['sub-1', register],
      ['', refuseRegistration],
    ],
    create: [
      [{ sub: 'sub-1', name: 'Ada', email: 'ada@futo.org' }],
      [{ sub: 'sub-1', name: 'Ada', email: 'ada@futo.org', disabled: undefined }],
      [{ id: 'u9', ...user }],
      [{ id: 'u9', sub: 's', name: '', email: 'e', deletionRequestedAt: null }],
    ],
    getById: [['u1']],
    get: [['u1']],
    list: [
      [{ limit: 2, sort: 'createdAt', order: 'desc' }],
      [{ limit: 3, sort: 'email', order: 'asc', cursor: undefined, q: undefined }],
      [{ limit: 50, sort: 'email', order: 'desc', cursor: 'u9', q: String.raw`Ada%_\x$&` }],
      [{ limit: 50, sort: 'createdAt', order: 'asc', cursor: 'u9' }],
      [{ limit: 1, sort: 'createdAt', order: 'asc', q: '' }],
      [{ limit: 0, sort: 'createdAt', order: 'asc', cursor: '' }],
      [{ limit: Number.NaN, sort: 'createdAt', order: 'desc' }],
    ],
    stats: [[{ week: at, month: later }]],
    hasRepositories: [['u1']],
    hasOpenBilling: [['u1']],
    getBySub: [['sub-1']],
    getByAccessToken: [['token']],
    getFeatureOverrides: [['u1']],
    getTestingGroupScopes: [['u1']],
    withTransaction: [
      [
        async (transaction) => {
          const subs = await transaction.getAllSubs();
          await transaction.updateSub('from', 'to');
          return {
            updates: [{ from: 'a', to: 'b' }],
            alreadyRemapped: subs.length,
            unused: 0,
            unmapped: subs,
            conflicts: [],
          };
        },
      ],
    ],
    getAllSubs: [[]],
    updateSub: [['from', 'to']],
    update: [
      ['u1', { disabled: true }],
      ['u1', { name: 'Ada', email: 'ada@futo.org' }],
      ['u1', { disabled: undefined, name: 'Ada', deletionRequestedAt: null }],
      ['u1', { deletionRequestedAt: at }],
      ['u1', {}],
      ['u1', { disabled: undefined }],
    ],
    requestDeletion: [['u1', audit]],
    getDueForDeletion: [[later]],
    delete: [['u1']],
    deleteAccount: [
      ['u1', ['r1', 'r2']],
      ['u1', ['r1']],
      ['u1', []],
    ],
  },
});

const entry = {
  id: 'a1',
  email: null,
  inviteCode: 'CODE',
  invited: true,
  inviteUsed: false,
  inviteUsedAt: null,
  createdAt: at,
  inviteEmailSentAt: null,
  discordUserId: null,
  batchId: null,
  discordUsername: null,
};

const discordEntry = { ...entry, email: 'ada@futo.org', discordUserId: 'd1', batchId: 'b1', inviteUsedAt: later };

const unusedEntry = byStatement('a plain entry', [
  ['select *', [entry]],
  ['update', [{ id: 'a1' }]],
]);

const consumption = [
  byStatement('a plain entry that was used before', [['select *', [entry]]]),
  byStatement('a discord entry', [
    ['select *', [discordEntry]],
    ['update', [{ id: 'a2' }]],
  ]),
  byStatement('empty discord ids', [
    ['select *', [{ ...entry, discordUserId: '', batchId: '' }]],
    ['update', [{ id: 'a1' }]],
  ]),
  throwing('40P01'),
];

compareRepositories({
  Original: OriginalAllowlist,
  Ported: UserAllowlistRepository,
  rows: [entry, discordEntry, { ...entry, id: 'a3' }],
  rowsOf: {
    countInvites: [
      { source: 'discord', state: 'used', count: '2' },
      { source: 'email', state: 'invited', count: '9007199254740993' },
      { source: 'other', state: 'staged', count: '0' },
    ],
    deleteByEmail: [{ id: 'a1' }],
    markUsed: unusedEntry,
    consumeInviteCode: unusedEntry,
  },
  answers: { markUsed: consumption, consumeInviteCode: consumption, create: [throwing('23505')] },
  cases: {
    create: [
      [{ email: 'ada@futo.org', inviteCode: 'CODE', invited: false }],
      [{ email: null, inviteCode: 'CODE', invited: undefined }],
      [{ inviteCode: 'CODE' }],
      [
        {
          id: 'a9',
          email: 'ada@futo.org',
          inviteCode: 'CODE',
          invited: true,
          inviteUsed: true,
          inviteUsedAt: at,
          inviteEmailSentAt: later,
          discordUserId: 'd1',
          discordUsername: 'ada',
          batchId: 'b1',
          createdAt: at,
        },
      ],
    ],
    list: [
      [{ limit: 2 }],
      [{ limit: 3, cursor: undefined }],
      [{ limit: 2, cursor: 'a0' }],
      [{ limit: 50, cursor: '' }],
      [{ limit: 0 }],
    ],
    getByEmail: [['ada@futo.org']],
    oldestStaged: [[5], [0]],
    countInvites: [[]],
    markUsed: [['a1']],
    consumeInviteCode: [['CODE']],
    update: [
      ['a1', { invited: true }],
      ['a1', { inviteEmailSentAt: later }],
      ['a1', { email: null, invited: undefined }],
      ['a1', {}],
    ],
    deleteByEmail: [['ada@futo.org']],
  },
});

const session = {
  id: 's1',
  userId: 'u1',
  accessToken: 'token',
  connectionId: null,
  kind: null,
  createdAt: at,
  lastSeenAt: null,
  lastSeenIp: null,
  userAgent: 'agent',
};

const activity = {
  id: 's1',
  kind: 'web',
  createdAt: at,
  lastSeenAt: null,
  lastSeenIp: null,
  userAgent: null,
  connectionId: 'c1',
  connectionName: 'Immich',
  connectionType: 'immich',
};

compareRepositories({
  Original: OriginalSessions,
  Ported: SessionRepository,
  rows: [session, { ...session, id: 's2', connectionId: 'c1', kind: 'device', lastSeenAt: later, lastSeenIp: '::1' }],
  rowsOf: {
    getByUser: [
      { id: 's2', userId: 'u1' },
      { id: 's1', userId: 'u1' },
    ],
    getActivityByUser: [
      { ...activity, lastSeenAt: later, lastSeenIp: '::1', userAgent: 'agent' },
      { ...activity, id: 's2', createdAt: null, connectionId: null, connectionName: null, connectionType: null },
    ],
  },
  answers: { create: [throwing('23505'), throwing('23503')] },
  cases: {
    create: [
      [{ userId: 'u1', accessToken: 'token' }],
      [{ userId: 'u1', accessToken: 'token', kind: 'web', lastSeenAt: at, lastSeenIp: null, userAgent: 'agent' }],
      [{ userId: 'u1', connectionId: 'c1', accessToken: 'token', kind: 'device', lastSeenAt: at, lastSeenIp: '::1' }],
      [{ id: 's9', userId: 'u1', connectionId: null, accessToken: 'token', kind: undefined, createdAt: at }],
    ],
    getByUser: [['u1']],
    getActivityByUser: [['u1']],
    touch: [
      ['s1', { lastSeenIp: '::1', userAgent: 'agent' }],
      ['s1', { lastSeenIp: undefined, userAgent: null }],
      ['s1', { lastSeenIp: null }],
      ['s1', {}],
    ],
    delete: [['s1']],
    deleteOwned: [['u1', 's1']],
    deleteOtherWebSessions: [['u1', 's1']],
    deleteByUser: [['u1']],
  },
});

const apiToken = {
  id: 't1',
  name: 'grafana',
  prefix: 'fbt_12345678',
  scopes: ['billing:read', 'a"b\\c'],
  expiresAt: null,
  createdAt: at,
  lastUsedAt: null,
  lastUsedIp: null,
};

const usedToken = { ...apiToken, id: 't2', scopes: [], expiresAt: later, lastUsedAt: at, lastUsedIp: '::1' };

const newToken = {
  userId: 'u1',
  name: 'grafana',
  tokenHash: 'hash',
  prefix: 'fbt_12345678',
  scopes: ['billing:read', String.raw`a"b\c`],
  expiresAt: null,
};

const tokensInUse = (count) =>
  byStatement(`${count} tokens`, [
    ['count(*)', [{ count }]],
    ['insert', [apiToken]],
    ['select "id"', [{ id: 'u1' }]],
  ]);

compareRepositories({
  Original: OriginalApiTokens,
  Ported: ApiTokenRepository,
  rows: [apiToken, usedToken],
  rowsOf: {
    createWithinLimit: tokensInUse('1'),
    getByHash: [
      {
        id: 'u1',
        name: 'Ada',
        email: 'ada@futo.org',
        apiTokenId: 't1',
        scopes: ['billing:read'],
        expiresAt: later,
        lastUsedAt: null,
        lastUsedIp: '::1',
        featureOverrides: authenticated.featureOverrides,
        testingGroups: scopes,
      },
    ],
    deleteOwned: [{ tokenHash: 'hash' }],
    rotateOwned: byStatement('an owned token', [
      ['for update', [{ tokenHash: 'previous' }]],
      ['update', [usedToken]],
    ]),
  },
  answers: {
    createWithinLimit: [tokensInUse('0'), tokensInUse('2'), tokensInUse('3'), tokensInUse('x'), throwing('23505')],
    rotateOwned: [
      byStatement('a token that vanished', [['for update', [{ tokenHash: 'previous' }]]]),
      throwing('23505'),
    ],
  },
  cases: {
    createWithinLimit: [
      [newToken, 3],
      [{ ...newToken, scopes: [], expiresAt: later }, 0],
      [{ id: 't9', ...newToken, createdAt: at, lastUsedAt: null, lastUsedIp: '::1' }, 50],
    ],
    getByUser: [['u1']],
    getByHash: [['hash']],
    touch: [
      ['t1', '::1'],
      ['t1', null],
    ],
    renameOwned: [['u1', 't1', '']],
    rotateOwned: [
      ['u1', 't1', { tokenHash: 'hash', prefix: 'fbt_1', expiresAt: later }],
      ['u1', 't1', { tokenHash: 'hash', prefix: 'fbt_1', expiresAt: null }],
    ],
    deleteOwned: [['u1', 't1']],
  },
});

const inviteCode = {
  id: 'i1',
  code: 'CODE',
  name: 'launch',
  maxUses: null,
  expiresAt: null,
  revokedAt: null,
  createdAt: at,
};

const limitedCode = (maxUses, uses) =>
  byStatement(`${uses} of ${maxUses} uses`, [
    ['for update', [{ id: 'i1', maxUses }]],
    ['count(*)', [{ uses }]],
  ]);

compareRepositories({
  Original: OriginalInviteCodes,
  Ported: InviteCodeRepository,
  rows: [
    { ...inviteCode, uses: '0' },
    { ...inviteCode, id: 'i2', maxUses: 5, expiresAt: later, revokedAt: at, uses: '9007199254740993' },
  ],
  rowsOf: {
    listRedemptions: [
      { userId: 'u1', email: 'ada@futo.org', createdAt: later },
      { userId: null, email: null, createdAt: at },
    ],
    claim: [{ id: 'i1', maxUses: 2, uses: '1' }],
  },
  answers: {
    isTaken: [
      byStatement('a code', [['"inviteCodes"', [{ id: 'i1' }]]]),
      byStatement('an allowlist entry', [['"userAllowlist"', [{ id: 'a1' }]]]),
    ],
    create: [byStatement('a row that vanished', [['insert', [{ id: 'i1' }]]]), throwing('23505')],
    claim: [
      limitedCode(null, 'unread'),
      limitedCode(2, '1'),
      limitedCode(2, '2'),
      limitedCode(2, '3'),
      limitedCode(0, '0'),
      byStatement('no count', [['for update', [{ id: 'i1', maxUses: 1 }]]]),
    ],
    recordRedemption: [throwing('23505')],
  },
  cases: {
    create: [
      [{ name: 'launch', code: 'CODE', maxUses: null, expiresAt: null }],
      [{ name: 'launch', code: 'CODE', maxUses: 5, expiresAt: later }],
      [{ name: 'launch', code: 'CODE' }],
      [{ id: 'i9', name: 'launch', code: 'CODE', maxUses: undefined, revokedAt: at, createdAt: at }],
    ],
    list: [[]],
    get: [['i1']],
    listRedemptions: [['i1']],
    isTaken: [[{ name: 'launch', code: 'CODE' }]],
    revoke: [['i1']],
    countUses: [[]],
    claim: [['CODE']],
    recordRedemption: [['i1', 'u1']],
  },
});

const ticket = {
  id: 'k1',
  token: 'token',
  oidcState: 'state',
  oidcCodeVerifier: 'verifier',
  userId: 'u1',
  repositoryId: 'r1',
  action: 'repository.delete',
  validAt: null,
  expiresAt: later,
  consumedAt: null,
  createdAt: at,
  connectionId: null,
};

const activeTicket = {
  id: 'k1',
  action: 'repository.disable-worm',
  repositoryId: 'r1',
  repositoryName: 'Photos',
  connectionId: null,
  connectionName: null,
  connectionSizeBytes: null,
  connectionRepositoryCount: '0',
  metrics: {
    sizeBytes: 12,
    lastStarted: '2026-01-02T03:04:05.123456+00:00',
    lastBackup: null,
    lastBackupStatus: 'complete',
    lastBackupDuration: 0.5,
  },
  meter: { sizeBytes: 0, objectCount: 0, lastUpdated: null },
};

compareRepositories({
  Original: OriginalTickets,
  Ported: TicketRepository,
  rows: [ticket, { ...ticket, repositoryId: null, connectionId: 'c1', action: 'connection.delete', validAt: at }],
  rowsOf: { getActive: [activeTicket] },
  answers: {
    getActive: [
      Object.defineProperty(
        () => [
          {
            ...activeTicket,
            action: 'connection.delete',
            repositoryId: null,
            repositoryName: null,
            connectionId: 'c1',
            connectionName: 'Immich',
            connectionSizeBytes: '9007199254740993',
            connectionRepositoryCount: '2',
          },
        ],
        'name',
        { value: 'a connection' },
      ),
    ],
    create: [throwing('23514')],
  },
  cases: {
    create: [
      [
        {
          token: 'token',
          oidcState: 'state',
          oidcCodeVerifier: 'verifier',
          userId: 'u1',
          repositoryId: 'r1',
          connectionId: undefined,
          action: 'repository.delete',
          expiresAt: later,
        },
      ],
      [
        {
          token: 'token',
          oidcState: 'state',
          oidcCodeVerifier: 'verifier',
          userId: 'u1',
          repositoryId: null,
          connectionId: 'c1',
          action: 'connection.delete',
          expiresAt: later,
        },
      ],
    ],
    getPending: [['state']],
    getActive: [['k1', 'token']],
    activate: [['k1']],
    spend: [
      ['k1', 'token', 'repository.delete', { repositoryId: 'r1' }],
      ['k1', '', 'connection.delete', { connectionId: 'c1' }],
    ],
    deleteExpired: [[]],
  },
});

const override = {
  id: 'o1',
  userId: 'u1',
  flag: 'billing',
  value: true,
  setBy: 'staff',
  reason: null,
  createdAt: at,
  updatedAt: later,
};

compareRepositories({
  Original: OriginalFeatureFlags,
  Ported: FeatureFlagRepository,
  rows: [override, { ...override, id: 'o2', flag: 'families', value: false, reason: 'asked' }],
  rowsOf: {
    countsByFlag: [
      { flag: 'billing', count: '2' },
      { flag: 'families', count: '9007199254740993' },
    ],
    listByFlag: [
      { userId: 'u1', email: 'ada@futo.org', value: true, setBy: 'staff', reason: null, updatedAt: at },
      { userId: 'u2', email: 'bob@futo.org', value: false, setBy: 'staff', reason: 'asked', updatedAt: later },
    ],
    usersWithoutOverride: [
      { id: 'u2', email: 'bob@futo.org' },
      { id: 'u1', email: 'ada@futo.org' },
    ],
  },
  answers: { upsert: [throwing('23503')] },
  cases: {
    getByUser: [['u1']],
    upsert: [
      ['u1', 'billing', true, 'staff'],
      ['u1', 'billing', false, 'staff', undefined],
      ['u1', 'billing', false, 'staff', 'asked'],
      ['u1', 'billing', false, 'staff', ''],
    ],
    delete: [['u1', 'billing']],
    countsByFlag: [[]],
    listByFlag: [['billing']],
    usersWithoutOverride: [
      ['billing', 10],
      ['billing', 0],
    ],
  },
});

const group = {
  id: 'g1',
  name: 'Testers',
  description: null,
  stage: null,
  flags: [],
  createdAt: at,
  updatedAt: later,
  discordTesterRole: false,
};

const stagedGroup = {
  ...group,
  id: 'g2',
  description: 'd',
  stage: 'beta',
  flags: ['billing'],
  discordTesterRole: true,
};

const link = {
  id: 'l1',
  testingGroupId: 'g1',
  label: null,
  token: 'token',
  maxUses: null,
  uses: 0,
  expiresAt: null,
  revokedAt: null,
  createdBy: 'staff',
  createdAt: at,
};

compareRepositories({
  Original: OriginalTestingGroups,
  Ported: TestingGroupRepository,
  rows: [group, stagedGroup],
  rowsOf: {
    list: [
      { ...group, memberCount: '0' },
      { ...stagedGroup, memberCount: '12' },
    ],
    listMembers: [
      {
        userId: 'u1',
        email: 'ada@futo.org',
        name: 'Ada',
        addedBy: 'staff',
        inviteLinkId: null,
        inviteLinkLabel: null,
        createdAt: later,
      },
      {
        userId: 'u2',
        email: 'bob@futo.org',
        name: '',
        addedBy: 'invite-link',
        inviteLinkId: 'l1',
        inviteLinkLabel: 'Forum',
        createdAt: at,
      },
    ],
    countMembers: [{ count: '12' }],
    addMembers: [{ userId: 'u2' }, { userId: 'u1' }],
    existingIds: [{ id: 'g2' }, { id: 'g1' }],
    getUsers: [{ id: 'u1', email: 'ada@futo.org', disabled: true }],
    listLinks: [link, { ...link, id: 'l2', label: 'Forum', maxUses: 5, uses: 3, expiresAt: later, revokedAt: at }],
    getLink: [link],
    createLink: [link],
    getUsableLink: [{ id: 'g1', name: 'Testers', description: null }],
    join: [{ id: 'l1', testingGroupId: 'g1' }],
    listForUser: [
      { id: 'g1', name: 'Testers', stage: null, flags: ['a'], joinedAt: at },
      { id: 'g2', name: 'Zeta', stage: 'alpha', flags: [], joinedAt: later },
    ],
  },
  answers: {
    create: [throwing('23505')],
    update: [throwing('23505')],
    addMembers: [throwing('23503')],
    join: [byStatement('a member', [['for update', [{ id: 'l1', testingGroupId: 'g1' }]]]), throwing('23503')],
  },
  cases: {
    list: [[]],
    get: [['g1']],
    create: [
      [{ name: 'Testers', description: null, discordTesterRole: false, stage: null, flags: ['billing', 'x,"y"'] }],
      [{ name: 'Testers' }],
      [
        {
          id: 'g9',
          name: 'Testers',
          description: 'd',
          discordTesterRole: undefined,
          stage: 'beta',
          flags: [],
          createdAt: at,
          updatedAt: at,
        },
      ],
    ],
    update: [
      ['g1', { name: 'Testers', description: 'd', discordTesterRole: true, stage: 'beta', flags: [] }],
      ['g1', { stage: null, flags: undefined }],
      ['g1', {}],
    ],
    delete: [['g1']],
    listMembers: [['g1']],
    countMembers: [['g1']],
    addMembers: [
      ['g1', ['u1'], 'staff'],
      ['g1', ['u1', 'u2'], 'staff'],
    ],
    removeMember: [['g1', 'u1']],
    existingIds: [[['g1', 'g2']], [['g1']]],
    getUsers: [[['u1', 'u2']], [[]]],
    listLinks: [['g1']],
    getLink: [['g1', 'l1']],
    createLink: [
      [{ testingGroupId: 'g1', label: null, token: 'token', maxUses: null, expiresAt: null, createdBy: 'staff' }],
      [{ testingGroupId: 'g1', label: 'Forum', token: 'token', maxUses: 5, expiresAt: later, createdBy: 'staff' }],
      [{ id: 'l9', testingGroupId: 'g1', token: 'token', uses: 2, revokedAt: at, createdBy: 'staff', createdAt: at }],
    ],
    revokeLink: [['l1']],
    getUsableLink: [['token']],
    join: [['token', 'u1']],
    listForUser: [['u1']],
  },
  silent: { addMembers: [['g1', [], 'staff']], existingIds: [[[]]] },
});

const overrides = { announcement: 'Hi', nested: { list: [1, 'two', null] } };
const setting = { scope: 'global', value: overrides, updatedAt: at };
const anyValue = [[], 'text', 1.5, false, null].map((value) => [{ ...setting, value }]);

compareRepositories({
  Original: OriginalSettings,
  Ported: SettingsRepository,
  rows: [setting, { ...setting, scope: 'connection:restic', value: {} }],
  answers: Object.fromEntries(['list', 'getAll', 'get'].map((method) => [method, anyValue])),
  cases: {
    list: [[]],
    getAll: [[]],
    get: [['global']],
    set: [
      ['global', overrides],
      ['global', {}],
      ['global', { kept: null }],
    ],
    delete: [['global']],
  },
});

describe('settings with an undefined key', () => {
  it('are the JSON of the original once the driver writes them', async () => {
    const written = async (Repository) => {
      const { db, log } = recordingDatabase(() => [setting]);
      await new Repository(db).set('global', { kept: null, dropped: undefined });
      return log[0][1].slice(0, 3).map((parameter) => JSON.stringify(parameter));
    };
    const expected = await written(OriginalSettings);
    expect(expected).toEqual(['"global"', '{"kept":null}', '{"kept":null}']);
    expect(await written(SettingsRepository)).toEqual(expected);
  });
});

compareRepositories({
  Original: OriginalBetaInvites,
  Ported: BetaInvitesRepository,
  rows: [{ count: '12' }],
  cases: { getBackedUpAccountCount: [[]] },
});

const deadlocksThenAnswers = async (Repository, deadlocks, open) => {
  let remaining = deadlocks;
  const failure = databaseError('40P01');
  const { db, log } = recordingDatabase((sql) => {
    if (sql.includes('"sub"') && remaining-- > 0) {
      throw failure;
    }
    return [{ id: 'u1', disabled: false }];
  });
  let runs = 0;
  const outcome = await open(new Repository(db), async (repository) => {
    runs++;
    return repository.getBySub('sub-1');
  }).catch((error) => error);
  return { outcome, isSameError: outcome === failure, runs, log };
};

describe('transactions of UserRepository', () => {
  const register = (repository, operation) => repository.withRegistration('sub-1', ({ user }) => operation(user));

  for (const deadlocks of [0, 1, 2, 3, 4]) {
    it(`retries a registration after ${deadlocks} deadlocks as often as the original`, async () => {
      const expected = await deadlocksThenAnswers(OriginalUsers, deadlocks, register);
      expect(expected.runs).toBe(Math.min(deadlocks + 1, 3));
      expect(await deadlocksThenAnswers(UserRepository, deadlocks, register)).toStrictEqual(expected);
    });
  }

  it('joins the transaction it is given', async () => {
    const nested = async (Repository) => {
      const { db, log } = recordingDatabase(() => [{ id: 'u1', disabled: false }]);
      await db.transaction().execute(async (transaction) => {
        await register(new Repository(transaction), (repository) => repository.getBySub('sub-1'));
      });
      const refused = await db
        .transaction()
        .execute((transaction) => new Repository(transaction).delete('u1'))
        .catch(({ constructor, message }) => [constructor.name, message]);
      return { log, refused };
    };
    const expected = await nested(OriginalUsers);
    expect(expected.log.filter((entry) => entry === 'begin')).toHaveLength(2);
    expect(await nested(UserRepository)).toStrictEqual(expected);
  });
});
