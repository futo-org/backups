import { signUnsubscribeToken } from '@common/server/email';
import { jest } from '@jest/globals';
import { ApiTokenCacheRepository as OriginalApiTokenCache } from '@oracle/repositories/apiTokenCache.repository.ts';
import { AnnouncementService as OriginalAnnouncements } from '@oracle/services/api/announcement.service.ts';
import { isApiToken as original, ApiTokenService as OriginalApiTokens } from '@oracle/services/api/apiToken.service.ts';
import { BackupNotificationService as OriginalNotifications } from '@oracle/services/api/backupNotification.service.ts';
import { ConnectionService as OriginalConnections } from '@oracle/services/api/connection.service.ts';
import { DiscordService as OriginalDiscord } from '@oracle/services/api/discord.service.ts';
import { EmailPreferencesService as OriginalPreferences } from '@oracle/services/api/emailPreferences.service.ts';
import { FamilyService as OriginalFamilies } from '@oracle/services/api/family.service.ts';
import { MetaService as OriginalMeta } from '@oracle/services/api/meta.service.ts';
import { MetricsService as OriginalMetrics } from '@oracle/services/api/metrics.service.ts';
import { RepositoryService as OriginalRepositories } from '@oracle/services/api/repository.service.ts';
import { SessionService as OriginalSessions } from '@oracle/services/api/session.service.ts';
import { SupportLogService as OriginalSupportLogs } from '@oracle/services/api/supportLog.service.ts';
import { TestingGroupService as OriginalTestingGroups } from '@oracle/services/api/testingGroup.service.ts';
import { createHmac } from 'node:crypto';
import { apiEnv } from 'src/env.api.js';
import { env } from 'src/env.js';
import { ApiTokenCacheRepository } from 'src/repositories/apiTokenCache.repository.js';
import { AnnouncementService } from 'src/services/api/announcement.service.js';
import { ApiTokenService, isApiToken } from 'src/services/api/apiToken.service.js';
import { BackupNotificationService } from 'src/services/api/backupNotification.service.js';
import { ConnectionService } from 'src/services/api/connection.service.js';
import { DiscordService } from 'src/services/api/discord.service.js';
import { EmailPreferencesService } from 'src/services/api/emailPreferences.service.js';
import { FamilyService } from 'src/services/api/family.service.js';
import { MetaService } from 'src/services/api/meta.service.js';
import { MetricsService } from 'src/services/api/metrics.service.js';
import { RepositoryService } from 'src/services/api/repository.service.js';
import { SessionService } from 'src/services/api/session.service.js';
import { SupportLogService } from 'src/services/api/supportLog.service.js';
import { TestingGroupService } from 'src/services/api/testingGroup.service.js';
import { stopDate } from '../../js/clock.mjs';
import {
  compareServices,
  COUNTS,
  DATES,
  EMAILS,
  failing,
  IDS,
  immediate,
  logger,
  NUMBERS,
  TEXTS,
  unreliable,
  userOf,
} from './harness.mjs';

const NOW = Date.UTC(2026, 6, 31, 12, 34, 56, 789);
const DAY = 86_400_000;
const EXTRAS = [1, undefined, null, 'x', { deep: [null] }];
const STATUSES = ['incomplete', 'complete', 'warn', 'failed', 'cancelled', 'skipped'];
const SECRET = 'whsec_c2VjcmV0IGtleSBvZiB0aGUgd2ViaG9vaw==';

const settings = [{ ...env }, { ...apiEnv }];
beforeAll(() => stopDate(NOW));
afterAll(() => {
  Object.assign(env, settings[0]);
  Object.assign(apiEnv, settings[1]);
});

const crypto = () => ({
  randomHex: immediate((bytes) => 'ab'.repeat(bytes)),
  sha256Hex: immediate((value) => `sha256 of ${value}`),
});

const context = () => ({ addContext: immediate(undefined), assignContext: immediate(undefined) });

// Mostly the user of the request, so that most scenarios get past the check of the owner.
const ownerFor = ({ next, pick }, auth) => (next() < 0.85 ? auth.id : pick(IDS));

const instantAround = ({ pick }) => new Date(NOW + pick([-DAY, -300_001, -300_000, -1, 0, 1, DAY]));

// These two classes are private to their module, so the port cannot throw the same ones.
const PRIVATE = new Set(['FamilyInviteNotFoundException', 'TestingGroupInviteNotFoundException']);

const withoutPrivateClasses = ({ outcome, log }) => {
  const isPrivate = PRIVATE.has(outcome.thrown?.name);
  return { outcome: isPrivate ? { thrown: { ...outcome.thrown, class: 'private' } } : outcome, log };
};

describe('user-facing services', () => {
  it.each(['fbt_', 'fbt_a', 'FBT_a', ' fbt_a', '', 'fbt'])('isApiToken(%j) matches the original', (value) => {
    expect(isApiToken).not.toBe(original);
    expect(isApiToken(value)).toBe(original(value));
  });

  compareServices(
    'AnnouncementService',
    OriginalAnnouncements,
    AnnouncementService,
    (random) => {
      const { pick, list, next } = random;
      const row = () => ({
        id: pick(IDS),
        title: pick(TEXTS),
        body: pick(TEXTS),
        severity: pick(['info', 'success', 'warning', 'danger']),
        dismissable: next() < 0.5,
        showSignedOut: next() < 0.5,
        linkLabel: pick([null, '', 'More']),
        linkUrl: pick([null, '', 'https://futo.org']),
        expiresAt: pick(DATES),
        apps: ['web'],
        connectionTypes: [],
        featureFlags: [],
        testingGroupIds: [],
        createdBy: pick(TEXTS),
        createdAt: pick(DATES),
        updatedAt: pick(DATES),
        extra: pick(EXTRAS),
      });
      const { dependencies, delays } = unreliable(random, { announcements: { listActiveFor: list(12, row) } });
      const parameters = [next() < 0.8 ? userOf(random) : undefined, { app: pick(['web', 'immich', 'macos']) }];
      return { dependencies, delays, parameters };
    },
    { startsAt: NOW, reached: { list: ['duplicate'] } },
  );

  compareServices(
    'ApiTokenService',
    OriginalApiTokens,
    ApiTokenService,
    (random, method) => {
      const { pick, list, next } = random;
      const auth = userOf(random);
      const scopes = () => list(4, () => pick(['account:read', 'repositories:read', 'repositories:write']));
      const row = () => ({
        id: pick(IDS),
        name: pick(TEXTS),
        prefix: pick(TEXTS),
        scopes: pick([[], ['legacy'], scopes()]),
        expiresAt: pick([null, ...DATES]),
        createdAt: pick(DATES),
        lastUsedAt: pick([null, ...DATES]),
        lastUsedIp: pick([null, '', '::1']),
      });
      const use = () => ({
        expiresAt: next() < 0.6 ? null : instantAround(random),
        lastUsedAt: next() < 0.2 ? null : instantAround(random),
        lastUsedIp: pick([null, '', '::1', '10.0.0.1']),
      });
      const cached = () => ({ id: pick(IDS), auth: userOf(random), ...use() });
      const stored = () => ({
        id: pick(IDS),
        name: pick(TEXTS),
        email: pick(EMAILS),
        apiTokenId: pick(IDS),
        scopes: pick([[], ['legacy'], scopes()]),
        ...use(),
        featureOverrides: list(3, () => ({
          flag: pick(['families', 'billing', 'gone', 'toString']),
          value: next() < 0.5,
        })),
        testingGroups: list(2, () => ({ stage: pick([null, 'beta', 'alpha']), flags: pick([[], ['bit-units']]) })),
      });
      const { dependencies, delays } = unreliable(random, {
        apiTokens: {
          getByUser: list(4, row),
          createWithinLimit: next() < 0.8 ? row() : undefined,
          renameOwned: next() < 0.8 ? row() : undefined,
          rotateOwned: next() < 0.8 ? { token: row(), previousTokenHash: pick(TEXTS) } : undefined,
          deleteOwned: pick([undefined, '', 'hash', 'hash']),
          getByHash: next() < 0.8 ? stored() : undefined,
          touch: undefined,
        },
        cache: {
          get: immediate(next() < 0.5 ? cached() : undefined),
          set: immediate(undefined),
          delete: immediate(undefined),
        },
        crypto: crypto(),
        wideContext: context(),
      });
      const expiresAt = next() < 0.4 ? null : instantAround(random);
      const parameters = {
        list: [auth],
        create: [auth, { name: pick(TEXTS), scopes: scopes(), expiresAt }],
        update: [auth, pick(IDS), { name: pick(TEXTS) }],
        rotate: [auth, pick(IDS), { expiresAt }],
        revoke: [auth, pick(IDS)],
        authenticate: [pick(['fbt_secret', '']), pick([null, '', '::1', '10.0.0.1'])],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      startsAt: NOW,
      reached: {
        create: ['The expiration date must be in the future', 'An account can have at most 50 API tokens'],
        update: ['No API token with id 1'],
        rotate: ['The expiration date must be in the future', 'No API token with id 2'],
        revoke: ['No API token with id 3'],
        authenticate: ['Invalid API token', 'API token has expired', 'duplicate'],
      },
    },
  );

  compareServices(
    'BackupNotificationService',
    OriginalNotifications,
    BackupNotificationService,
    (random, method) => {
      const { pick, list, next } = random;
      const auth = userOf(random);
      const preferences = () => ({
        onSuccess: next() < 0.6,
        onWarning: next() < 0.6,
        onFailure: next() < 0.6,
        frequency: pick(['every', 'change']),
        onOverdue: next() < 0.5,
        overdueGraceHours: pick(NUMBERS),
      });
      const unset = {
        onSuccess: null,
        onWarning: null,
        onFailure: null,
        frequency: null,
        onOverdue: null,
        overdueGraceHours: null,
      };
      const overrides = () => ({
        id: pick(IDS),
        name: pick(TEXTS),
        type: pick(['immich', 'restic']),
        ...(next() < 0.5 ? preferences() : unset),
        reportsSchedule: next() < 0.5,
        extra: pick(EXTRAS),
      });
      const recipient = () => ({
        repositoryName: pick([...TEXTS, '<b>&"\'']),
        connectionName: pick(TEXTS),
        email: pick(EMAILS),
        disabled: next() < 0.1,
        ...(next() < 0.7 ? preferences() : unset),
        ...random.partial({ onSuccess: null, frequency: null, onOverdue: null }, 0.7),
      });
      const { dependencies, delays } = unreliable(random, {
        notifications: {
          getDefaults: next() < 0.6 ? preferences() : undefined,
          getConnectionOverrides: list(4, overrides),
          saveDefaults: undefined,
          saveConnectionOverride: undefined,
          deleteConnectionOverride: undefined,
          getRecipient: next() < 0.95 ? recipient() : undefined,
        },
        connections: {
          getById: next() < 0.9 ? { id: '1', userId: ownerFor(random, auth), type: 'immich' } : undefined,
        },
        suppressions: { reasons: pick([[], [], [], ['unsubscribed'], ['bounced'], ['complained', 'unsubscribed']]) },
        email: { isEnabled: immediate(next() < 0.9), send: undefined },
        logger: logger(),
      });
      const update = {
        ...preferences(),
        ...random.partial({ onOverdue: undefined, overdueGraceHours: undefined }, 0.6),
      };
      const backup = {
        repositoryId: pick(IDS),
        status: pick([...STATUSES, 'complete', 'warn', 'failed']),
        previousStatus: pick([undefined, ...STATUSES]),
        missedBackupAnnounced: next() < 0.4,
        finishedAt: pick(DATES),
        durationMs: pick([
          0,
          1,
          500,
          2_147_483_647,
          Number.MAX_SAFE_INTEGER,
          999,
          59_499,
          59_500,
          3_599_500,
          90_061_000,
          -5000,
        ]),
      };
      const parameters = {
        getSettings: [auth],
        updateDefaults: [auth, update],
        updateConnection: [auth, pick(IDS), update],
        resetConnection: [auth, pick(IDS)],
        notifyBackupEnd: [backup],
      };
      const prepare = () =>
        Object.assign(apiEnv, {
          OIDC_REDIRECT_URI: pick([
            'http://localhost:5173/api/auth/oidc/callback',
            'https://USER:pw@é.example:443/x?y',
          ]),
        });
      return { dependencies, delays, prepare, parameters: parameters[method] };
    },
    {
      normalize: ({ outcome, log }, method) => ({
        // Without a result to tell scenarios apart, the emails and the calls before them do.
        outcome: method === 'notifyBackupEnd' ? { ...outcome, calls: log.length } : outcome,
        log,
      }),
      startsAt: NOW,
      reached: {
        updateConnection: ['No connection with id 1'],
        resetConnection: ['No connection with id 2'],
      },
    },
  );

  compareServices(
    'ConnectionService',
    OriginalConnections,
    ConnectionService,
    (random, method) => {
      const { pick, list, next } = random;
      const auth = userOf(random);
      const id = pick(IDS);
      const types = () => pick(['immich', 'restic', 'restic']);
      const connection = () => ({
        id: next() < 0.6 ? id : pick(IDS),
        userId: ownerFor(random, auth),
        type: types(),
        name: pick(TEXTS),
        createdAt: pick(DATES),
        lastSeenAt: pick([null, ...DATES]),
        clientName: pick(TEXTS),
      });
      const total = () => pick([null, undefined, '0', '0', '0', ...COUNTS, 3]);
      const counted = () => {
        const { userId, clientName, ...row } = connection();
        const totals = { sizeBytes: total(), objectCount: total(), billableBytes: total() };
        return { ...row, repositoryCount: total(), sessionCount: total(), ...totals };
      };
      const repository = (owner) => ({
        id: pick(IDS),
        userId: owner,
        worm: next() < 0.2,
        name: pick(TEXTS),
        siteCode: 's1',
        storageClusterCode: 'c1',
        connectionId: pick(['default', 'default', id, ...IDS]),
      });
      const ticket = {
        id: pick(IDS),
        token: 'token',
        oidcState: 'state',
        oidcCodeVerifier: 'verifier',
        userId: auth.id,
        repositoryId: null,
        action: 'connection.delete',
        validAt: pick([null, ...DATES]),
        expiresAt: pick(DATES),
        consumedAt: pick([null, ...DATES]),
        createdAt: pick(DATES),
        connectionId: id,
      };
      const deleted = list(3, () => repository(auth.id));
      const repositoryIds = list(3, () => pick(IDS));
      const missing = next() < 0.1 ? 1 : 0;
      const refusal = pick(['23503', '23505', undefined]);
      const { dependencies, delays } = unreliable(random, {
        connections: {
          getByUserWithRepositoryCounts: list(4, counted),
          getById: next() < 0.95 ? connection() : undefined,
          create: connection(),
          update: connection(),
          delete: next() < 0.3 ? failing(Object.assign(new Error('refused'), { code: refusal })) : undefined,
          getOrCreateDefault: { ...connection(), id: 'default' },
          getByUser: list(5, connection),
          deleteWithRepositories(_, audit) {
            return this.audits.write(audit(deleted));
          },
        },
        repositories: {
          getByIds: repositoryIds.slice(missing).map(() => repository(ownerFor(random, auth))),
          reparent: undefined,
        },
      });
      const parameters = {
        list: [auth],
        create: [auth, { type: types(), name: pick(TEXTS) }],
        update: [auth, id, pick([{}, { name: undefined }, { name: 'é' }, { name: '' }])],
        delete: [auth, id, next() < 0.4],
        deleteWithRepositories: [ticket, id],
        adopt: [auth, id, { repositoryIds }],
      };
      return { dependencies, others: { audits: { write: undefined } }, delays, parameters: parameters[method] };
    },
    {
      startsAt: NOW,
      serialized: ['list'],
      reached: {
        create: [/connection-restic/],
        update: ['No connection with id 1', 'Unauthorized'],
        delete: ['Connection is in use by a signed-in device; sign it out first', /repositor/, 'refused'],
        deleteWithRepositories: ['No connection with id 1', /write-only/],
        adopt: ['One or more repositories do not exist', 'Unauthorized', /belongs to a connection of another type/],
      },
    },
  );

  compareServices(
    'SessionService',
    OriginalSessions,
    SessionService,
    (random, method) => {
      const { pick, list, next } = random;
      const auth = userOf(random);
      const id = pick(['session', 'session', ...IDS]);
      const row = () => ({
        id: pick(['session', ...IDS]),
        kind: pick([null, 'web', 'device', 'other', '']),
        createdAt: pick(DATES),
        lastSeenAt: pick([null, ...DATES]),
        lastSeenIp: pick([null, '', '::1']),
        userAgent: pick([null, ...TEXTS]),
        connectionId: pick([null, '', 'c', 'c', 'c']),
        connectionName: pick([null, '', 'NAS', 'NAS', 'NAS']),
        connectionType: pick([null, '', 'immich', 'restic', 'restic']),
      });
      const { dependencies, delays } = unreliable(random, {
        sessions: {
          getActivityByUser: list(5, row),
          deleteOwned: next() < 0.7,
          deleteOtherWebSessions: pick(NUMBERS),
        },
      });
      const parameters = { list: [auth], revoke: [auth, id], revokeOtherWebSessions: [auth] };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      startsAt: NOW,
      reached: { revoke: ['Use logout to end the current session', 'No session with id 1'] },
    },
  );

  compareServices(
    'DiscordService',
    OriginalDiscord,
    DiscordService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const auth = userOf(random);
      const present = (make) => (next() < 0.85 ? make() : undefined);
      const request = (allowlistId = pick([null, null, null, '', 'entry'])) => ({
        id: pick(IDS),
        code: pick(TEXTS),
        discordUserId: pick(IDS),
        discordUsername: pick(TEXTS),
        expiresAt: next() < 0.8 ? new Date(NOW + pick([0, 1, DAY])) : new Date(NOW - 1),
        createdAt: pick(DATES),
        allowlistId,
        usedAt: pick([null, ...DATES]),
      });
      const link = () => ({
        id: pick(IDS),
        userId: pick(IDS),
        discordUserId: pick(IDS),
        discordUsername: pick(TEXTS),
        createdAt: pick(DATES),
        extra: pick(EXTRAS),
      });
      const batch = () => ({
        id: pick(IDS),
        guildId: pick(IDS),
        channelId: pick(IDS),
        messageId: pick([null, ...IDS]),
        maxClaims: pick(NUMBERS),
        createdByDiscordUserId: pick(IDS),
        createdAt: pick(DATES),
        cancelledAt: pick([null, ...DATES]),
        remaining: pick(NUMBERS),
        extra: pick(EXTRAS),
      });
      const ticket = () => ({
        id: pick(IDS),
        threadId: pick(IDS),
        staffThreadId: pick([null, ...IDS]),
        freshdeskTicketId: pick(IDS),
        discordUserId: pick(IDS),
        userId: pick([null, ...IDS]),
        emailSubscribed: next() < 0.5,
        lastMirroredMessageId: pick([null, ...IDS]),
        lastStaffMirroredMessageId: pick([null, ...IDS]),
        lastFreshdeskConversationId: pick([null, ...IDS]),
        closedAt: pick([null, ...DATES]),
        createdAt: pick(DATES),
        extra: pick(EXTRAS),
      });
      const summary = () => ({
        id: pick(IDS),
        name: pick(TEXTS),
        email: pick(EMAILS),
        createdAt: pick(DATES),
        connectionCount: pick([null, ...COUNTS]),
        repositoryCount: pick([null, ...COUNTS]),
        lastSeenAt: pick([null, ...DATES]),
      });
      const claim = pick([
        { status: 'linked' },
        { status: 'used' },
        { status: 'exhausted' },
        { status: 'cancelled' },
        { status: 'unknownBatch' },
        { status: 'ok', request: request(), remaining: pick([null, ...NUMBERS]) },
        { status: 'ok', request: request('entry'), remaining: pick([null, ...NUMBERS]) },
      ]);
      const { dependencies, delays } = unreliable(random, {
        discord: {
          deleteExpiredRequests: undefined,
          createRequest: request(),
          getRequestByCode: present(request),
          link: present(link),
          getLinkByDiscordUserId: present(link),
          updateUsername: next() < 0.8,
          createBatch: batch(),
          setBatchMessage: next() < 0.8,
          claimInvite: claim,
          listInviteBatches: list(3, batch),
          getInviteBatch: present(batch),
          createTicket: ticket(),
          getTicketByThread: present(ticket),
          getTicketByFreshdeskId: present(ticket),
          listOpenTickets: list(3, ticket),
          updateTicket: next() < 0.8,
          grantTicketFeature: next() < 0.5,
          revokeTicketFeature: undefined,
          listTicketFeatureGrants: list(3, () => pick(IDS)),
          listUngrantedTesters: list(3, () => pick(IDS)),
          listUnwelcomedTesters: list(3, () => pick(IDS)),
          markTesterRoleGranted: undefined,
          markTesterWelcomed: undefined,
          getUserSummary: present(summary),
        },
        crypto: crypto(),
      });
      const [id, code] = [pick(IDS), pick(TEXTS)];
      const user = { discordUserId: pick(IDS), discordUsername: pick(TEXTS) };
      const mirrored = () => ({
        lastMirroredMessageId: pick([undefined, ...IDS]),
        lastStaffMirroredMessageId: pick([undefined, ...IDS]),
      });
      const parameters = {
        createLinkRequest: [user],
        getLinkRequest: [code],
        confirmLinkRequest: [auth, code],
        getLink: [id],
        updateLinkUsername: [id, { discordUsername: pick(TEXTS) }],
        createInviteBatch: [
          { guildId: pick(IDS), channelId: pick(IDS), maxClaims: pick(NUMBERS), createdByDiscordUserId: pick(IDS) },
        ],
        setInviteBatchMessage: [id, { messageId: pick(IDS) }],
        createInvite: [{ ...user, ...partial({ batchId: pick([undefined, 'b', '']) }, 0.3) }],
        listInviteBatches: [],
        getInviteBatch: [id],
        getInvite: [code],
        createTicket: [
          {
            threadId: pick(IDS),
            freshdeskTicketId: pick(IDS),
            discordUserId: pick(IDS),
            ...partial({ staffThreadId: pick([null, ...IDS]), userId: pick([null, ...IDS]), ...mirrored() }, 0.3),
          },
        ],
        getTicketByThread: [id],
        getTicketByFreshdeskId: [id],
        listOpenTickets: [],
        updateTicket: [
          id,
          partial(
            {
              emailSubscribed: next() < 0.5,
              ...mirrored(),
              lastFreshdeskConversationId: pick(IDS),
              closed: next() < 0.5,
            },
            0.4,
          ),
        ],
        enableSupportMode: [id, { discordUserId: pick(IDS) }],
        listSupportModeTickets: [],
        disableSupportMode: [id],
        listPendingTesters: [],
        markTesterRoleGranted: [id, { needsWelcome: next() < 0.5 }],
        markTesterWelcomed: [id],
        getUserSummary: [id],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      startsAt: NOW,
      reached: {
        getLinkRequest: ['Unknown or expired link code'],
        confirmLinkRequest: ['Unknown or expired link code'],
        getLink: ['No link for Discord user 1'],
        updateLinkUsername: ['No link for Discord user 1'],
        setInviteBatchMessage: ['No invite batch with id 1'],
        createInvite: [
          'ALREADY_LINKED',
          'INVITE_USED',
          'BATCH_EXHAUSTED',
          'BATCH_CANCELLED',
          'No invite batch with id undefined',
          'No invite batch with id b',
        ],
        getInviteBatch: ['No invite batch with id 1'],
        getInvite: ['Unknown or expired link code'],
        getTicketByThread: ['No ticket for thread 1'],
        getTicketByFreshdeskId: ['No ticket for Freshdesk ticket 1'],
        updateTicket: ['No ticket with id 1'],
        enableSupportMode: ['No link for Discord user 1'],
        getUserSummary: ['No user with id 1'],
      },
    },
  );

  compareServices(
    'EmailPreferencesService',
    OriginalPreferences,
    EmailPreferencesService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const { dependencies, delays } = unreliable(random, {
        suppressions: {
          reasons: list(3, () => pick(['bounced', 'complained', 'unsubscribed'])),
          add: undefined,
          remove: undefined,
        },
        logger: logger(),
      });
      const token = signUnsubscribeToken(pick(EMAILS), pick(['secret', 'secret', 'secret', 'other']));
      const given = pick([token, token, token, token, `${token}.x`, '', '.', token.slice(1)]);
      const event = {
        type: pick(['email.complained', 'email.bounced', 'email.bounced', 'email.delivered', '']),
        ...partial(
          {
            data: partial(
              {
                to: list(3, () => pick(EMAILS)),
                bounce: partial({ type: pick(['Permanent', 'Permanent', 'Transient']), message: pick(TEXTS) }, 0.2),
              },
              0.1,
            ),
            created_at: 'now',
          },
          0.1,
        ),
      };
      const body = Buffer.from(next() < 0.95 ? JSON.stringify(event) : pick(['{', 'null', '[]', '{"type":1}']));
      const headers = {
        id: pick(['msg_1', 'msg_1', 'msg_1', 'msg_1', '', undefined]),
        timestamp: String(Math.floor(NOW / 1000) + pick([0, 0, 0, 299, -301])),
      };
      const signature = createHmac('sha256', Buffer.from(SECRET.slice(6), 'base64'))
        .update(`${headers.id}.${headers.timestamp}.`)
        .update(body)
        .digest('base64');
      headers.signature = pick([`v1,${signature}`, `v0,x v1,${signature}`, `v1,${signature}`, 'v1,bad', undefined]);
      const parameters = {
        getSubscription: [given],
        unsubscribe: [given, pick(TEXTS)],
        resubscribe: [given],
        handleResendWebhook: [headers, next() < 0.95 ? body : undefined],
      };
      const secrets = {
        EMAIL_UNSUBSCRIBE_SECRET: pick(['secret', 'secret', 'secret', 'secret', '', undefined]),
        RESEND_WEBHOOK_SECRET: pick([SECRET, SECRET, SECRET, SECRET, SECRET, '', undefined]),
      };
      const prepare = () => {
        env.EMAIL_UNSUBSCRIBE_SECRET = secrets.EMAIL_UNSUBSCRIBE_SECRET;
        apiEnv.RESEND_WEBHOOK_SECRET = secrets.RESEND_WEBHOOK_SECRET;
      };
      return { dependencies, delays, prepare, parameters: parameters[method] };
    },
    {
      startsAt: NOW,
      reached: {
        getSubscription: ['Email preferences are not configured', 'This unsubscribe link is invalid'],
        unsubscribe: ['Email preferences are not configured', 'This unsubscribe link is invalid'],
        resubscribe: ['Email preferences are not configured', 'This unsubscribe link is invalid'],
        handleResendWebhook: ['Not Found', 'Invalid webhook signature'],
      },
    },
  );

  compareServices(
    'FamilyService',
    OriginalFamilies,
    FamilyService,
    (random, method) => {
      const { pick, list, next } = random;
      const auth = userOf(random);
      const [own, other] = ['account', 'family'];
      const membership = (accountId = own) => ({
        billingAccountId: accountId,
        ownerId: next() < 0.8 === (method !== 'leave') ? auth.id : pick(['owner', ...IDS]),
      });
      const member = () => ({
        id: pick([auth.id, ...IDS]),
        name: pick(TEXTS),
        email: pick(EMAILS),
        joinedAt: pick(DATES),
        billableBytes: pick([null, ...COUNTS, 12]),
        extra: pick(EXTRAS),
      });
      const invite = () => ({
        id: pick(IDS),
        billingAccountId: next() < 0.9 ? other : own,
        email: pick(EMAILS),
        tokenHash: 'hash',
        ownerName: pick(TEXTS),
        createdAt: pick(DATES),
        expiresAt: pick(DATES),
        emailSentAt: pick([null, ...DATES]),
        extra: pick(EXTRAS),
      });
      const { dependencies, delays } = unreliable(
        random,
        {
          billingAccounts: {
            getOrCreateMembership: () => membership(),
            getMembers: list(4, member),
            getPendingInvites: list(3, invite),
            lockAccounts: undefined,
            revokePendingInvites: next() < 0.8,
            createInvite: invite(),
            markInviteEmailSent: undefined,
            getPendingInviteByTokenHash: () => (next() < 0.9 ? invite() : undefined),
            markInviteAccepted: undefined,
            moveMember: undefined,
            deleteAccount: undefined,
            lockUser: undefined,
            getMembership: () => pick([membership(), membership(), membership(), membership(other), undefined]),
            getOrCreateOwnedAccount: 'fresh',
            countMembers: () => pick([0, 1, 1, 1, 1, 2]),
            getLastLeftFamilyAt: () =>
              pick([null, null, undefined, new Date(0), new Date(NOW - 30 * DAY), new Date(NOW - 5 * DAY)]),
            withTransaction(work) {
              return work(this.billingAccounts);
            },
          },
          checkouts: {
            closeCheckoutsToJoinFamily: list(2, () => pick(IDS)),
            syncCancelledPayments: undefined,
          },
          database: { withLock: (_lock, _key, work) => work() },
          crypto: crypto(),
          email: { isEnabled: immediate(next() < 0.8), send: undefined },
          logger: logger(),
        },
        0.03,
      );
      const parameters = {
        get: [auth],
        invite: [auth, { email: pick(EMAILS) }],
        revokeInvite: [auth, pick(IDS)],
        preview: [pick(TEXTS)],
        join: [auth, pick(TEXTS)],
        removeMember: [auth, pick(['another', 'another', ...IDS])],
        leave: [auth],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      normalize: withoutPrivateClasses,
      startsAt: NOW,
      reached: {
        invite: ['Only the family owner can manage the family', 'ada@futo.org is already in your family'],
        revokeInvite: ['Only the family owner can manage the family', 'No pending invite with id 1'],
        preview: ['This family invite is invalid, expired or already used'],
        join: [
          'This family invite is invalid, expired or already used',
          'You are already in this family',
          'Leave your current family before joining another',
          'Remove the members of your own family before joining another',
          /^You left a family in the last \d+ days\. You can join one again after /,
        ],
        removeMember: ['The family owner cannot be removed', 'User another is not in this family'],
        leave: ['The family owner cannot leave; remove the other members instead'],
      },
    },
  );

  compareServices('MetaService', OriginalMeta, MetaService, (random) => {
    const { pick, list, next, partial } = random;
    const stored = () =>
      partial({ sync_interval: pick(NUMBERS), 5: null, note: pick(TEXTS), deep: { a: [1, null] } }, 0.4);
    const cluster = () => ({
      code: pick(['c1', 'c2']),
      display_name: pick(TEXTS),
      active: next() < 0.5,
      storage: { secret: 'hidden' },
    });
    const site = () => ({
      code: pick(['s1', 's2', '__proto__']),
      display_name: pick(TEXTS),
      description: pick(TEXTS),
      rest_url: 'https://rest.example',
      default_cluster: pick(['c1', 'c2']),
      clusters: list(3, cluster),
    });
    const { dependencies, delays } = unreliable(random, {
      topology: { get: immediate({ default_site: 's1', sites: list(3, site) }) },
      settings: { getAll: partial({ global: stored(), 'site:s1': stored(), 'cluster:c1': stored() }, 0.3) },
    });
    return { dependencies, delays, parameters: [] };
  });

  compareServices(
    'MetricsService',
    OriginalMetrics,
    MetricsService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const auth = userOf(random);
      const repository = { id: '1', userId: ownerFor(random, auth), name: 'x' };
      const entry = () => ({
        id: pick(IDS),
        repositoryId: pick(IDS),
        createdAt: pick(DATES),
        sizeBytes: pick([null, ...NUMBERS]),
        started: pick([null, ...DATES]),
        backup: pick([null, ...DATES]),
        backupDuration: pick([null, ...NUMBERS]),
        backupStatus: pick([null, ...STATUSES]),
      });
      const { dependencies, delays } = unreliable(random, {
        logger: logger(),
        repositories: { find: next() < 0.95 ? repository : undefined },
        metrics: { save: undefined },
        history: {
          create: undefined,
          recordOutcome: pick([undefined, ...STATUSES]),
          list: { items: list(3, entry), nextCursor: pick([null, 'next']) },
        },
        schedules: { clearOverdue: next() < 0.5 },
      });
      const instrument = () => ({ record: immediate(undefined), add: immediate(undefined) });
      const instruments = Object.fromEntries(
        [
          'repository_size',
          'last_started',
          'backup_skipped',
          'last_backup',
          'last_successful_backup',
          'last_backup_duration',
        ].map((name) => [`user_${name}`, instrument()]),
      );
      const byName = immediate(function (name) {
        return this[name];
      });
      const [id, query] = [pick(IDS), { cursor: pick(IDS), limit: pick(['1', '100', '0', '101', 'x', '']) }];
      const parameters = {
        submitBackupStart: [auth, id],
        submitBackupEnd: [auth, id, { durationMs: pick(NUMBERS), status: pick(STATUSES) }],
        submitRepositorySize: [auth, id, { sizeBytes: pick(NUMBERS) }],
        submitStructuredLog: [auth, { summary: pick(TEXTS), data: { 2: pick(TEXTS), b: null, 1: pick(EXTRAS) } }],
        listHistory: [auth, id, partial(query, 0.3)],
      };
      return {
        dependencies: {
          ...dependencies,
          notifications: { notifyBackupEnd: undefined },
          metricService: { getGauge: byName, getCounter: byName },
        },
        ...{ others: instruments, delays, parameters: parameters[method] },
      };
    },
    {
      normalize: (seen, method) =>
        method === 'submitStructuredLog' ? { ...seen, outcome: { ...seen.outcome, log: seen.log } } : seen,
      startsAt: NOW,
      unawaited: ['notifications.notifyBackupEnd'],
      reached: {
        submitBackupStart: ['No repository with id 1'],
        submitBackupEnd: ['No repository with id 1'],
        submitRepositorySize: ['No repository with id 1'],
        listHistory: ['No repository with id 1'],
      },
    },
  );

  it.each([
    [OriginalApiTokens, OriginalApiTokenCache],
    [ApiTokenService, ApiTokenCacheRepository],
  ])('dates the use of an API token to the end of its update', async (Service, Cache) => {
    const row = { id: 'u', name: 'Ada', email: 'a@b.c', apiTokenId: 't', scopes: [], expiresAt: null };
    const stored = { ...row, lastUsedAt: null, lastUsedIp: null, featureOverrides: [], testingGroups: [] };
    const touches = [];
    const apiTokens = {
      getByHash: async () => stored,
      touch: async () => {
        touches.push(Date.now() - NOW);
        jest.setSystemTime(Date.now() + 1000);
      },
    };
    const tokens = new Service(apiTokens, new Cache(), { sha256Hex: (value) => value }, { addContext: () => {} });
    try {
      for (const elapsed of [0, 301_000, 301_001]) {
        jest.setSystemTime(NOW + elapsed);
        await tokens.authenticate('fbt_secret', '::1');
      }
    } finally {
      jest.setSystemTime(NOW);
    }
    expect(touches).toStrictEqual([0, 301_001]);
  });

  it.each([OriginalMetrics, MetricsService])('answers a finished backup before its email is sent', async (Service) => {
    const auth = { id: 'u', name: 'Ada', email: 'a@b.c', features: {} };
    const instrument = { record: () => {}, add: () => {} };
    const metricService = { getGauge: () => instrument, getCounter: () => instrument };
    const started = Promise.withResolvers();
    const notifyBackupEnd = (backup) => {
      started.resolve(backup.status);
      return new Promise(() => {});
    };
    const metrics = new Service(
      ...[{}, { find: async () => ({ id: 'r', userId: 'u' }) }, { save: async () => {} }],
      ...[{ recordOutcome: async () => null }, { clearOverdue: async () => false }, { notifyBackupEnd }, metricService],
    );
    await metrics.submitBackupEnd(auth, 'r', { durationMs: 1, status: 'failed' });
    expect(await started.promise).toBe('failed');
  });

  compareServices(
    'RepositoryService',
    OriginalRepositories,
    RepositoryService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const auth = userOf(random);
      const ticket = {
        id: pick(IDS),
        token: 'token',
        oidcState: 'state',
        oidcCodeVerifier: 'verifier',
        userId: auth.id,
        repositoryId: pick([null, ...IDS]),
        action: pick(['repository.delete', 'repository.disable-worm']),
        validAt: pick([null, ...DATES]),
        expiresAt: pick(DATES),
        consumedAt: pick([null, ...DATES]),
        createdAt: pick(DATES),
        connectionId: null,
      };
      const repository = () => ({
        id: pick(['repo 1/é?', ...IDS]),
        userId: ownerFor(random, auth),
        worm: next() < 0.6,
        name: pick(TEXTS),
        siteCode: 's1',
        storageClusterCode: pick(['c1', 'c2']),
        connectionId: pick(IDS),
        connectionType: pick(['immich', 'restic']),
        metrics: { sizeBytes: pick(NUMBERS), lastBackup: pick([null, '2026-01-01T00:00:00.123456+00:00']) },
        meter: { sizeBytes: pick(NUMBERS), objectCount: 1, lastUpdated: null },
        schedule: pick([null, { paused: true, overdueSince: null }]),
        extra: pick(EXTRAS),
      });
      const row = () => ({
        id: pick(IDS),
        userId: auth.id,
        worm: next() < 0.5,
        name: pick(TEXTS),
        siteCode: 's1',
        storageClusterCode: 'c1',
        connectionId: pick(IDS),
        extra: pick(EXTRAS),
      });
      const { dependencies, delays } = unreliable(random, {
        jwt: { sign: immediate(pick(['token', 'a.b_c-d', 'p@ss:/?#é'])) },
        repositories: {
          create: row(),
          find: next() < 0.95 ? repository() : undefined,
          getByUser: list(3, repository),
          update: row(),
          disableWorm: undefined,
          delete: undefined,
        },
        wideContext: context(),
        connection: { getOrCreateDefault: { id: 'default', userId: auth.id, type: 'immich', name: 'x' } },
        topology: {
          getSite: immediate({
            code: 's1',
            display_name: 'One',
            description: '',
            default_cluster: 'c1',
            clusters: [],
            rest_url: pick(['https://rest.example', 'http://rest.example:8000/base?x#y', 'https://u:p@rest.example/']),
          }),
          getActiveCluster: immediate({ code: 'c1' }),
        },
        billing: { ensureBackupAllowed: undefined },
        schedules: { save: undefined },
      });
      const id = pick(IDS);
      const schedule = () => ({
        cron: pick(['0 2 * * *', '5 4 * * 1', '0 3 * * *']),
        timezone: pick(['UTC', 'Europe/Paris']),
      });
      const parameters = {
        create: [auth, { name: pick(TEXTS), worm: next() < 0.5, ...partial({ site: pick([undefined, 's1']) }, 0.3) }],
        get: [auth, id],
        getAll: [auth],
        update: [auth, id, partial({ name: pick(TEXTS), worm: pick([true, false, undefined]) }, 0.3)],
        updateSchedule: [
          auth,
          id,
          { schedules: list(5, schedule), paused: next() < 0.5, graceSeconds: pick([0, 60, 86_400]) },
        ],
        disableWorm: [ticket, id],
        createUrl: [auth, id],
        delete: [ticket, id],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      startsAt: NOW,
      reached: {
        get: ['No repository with id 1'],
        update: ['Refusing to disable write-only on repository, use DELETE /repository/:id/worm'],
        updateSchedule: ['No repository with id 1'],
        disableWorm: ['Repository is not write-only'],
        createUrl: ['No repository with id 1'],
        delete: ['No repository with id 1'],
      },
    },
  );

  compareServices(
    'SupportLogService',
    OriginalSupportLogs,
    SupportLogService,
    (random, method) => {
      const { pick, next, partial } = random;
      const auth = userOf(random);
      const session = () => ({
        id: pick(IDS),
        userId: ownerFor(random, auth),
        connectionId: pick([null, '', ...IDS]),
        jobId: pick(TEXTS),
        jobName: pick(TEXTS),
        includesPaths: next() < 0.5,
        clientVersion: pick([null, ...TEXTS]),
        lineCount: pick(COUNTS),
        byteCount: pick(COUNTS),
        batchCount: pick(COUNTS),
        droppedLineCount: pick(COUNTS),
        createdAt: pick(DATES),
        lastBatchAt: pick([null, ...DATES]),
        finishedAt: pick([null, null, null, null, ...DATES]),
      });
      const { dependencies, delays } = unreliable(random, {
        sessions: {
          create: session(),
          getById: next() < 0.9 ? session() : undefined,
          addStats: pick(['applied', 'duplicate', 'missing']),
        },
        jwt: { sign: immediate(pick(TEXTS)) },
        wideContext: context(),
      });
      const stats = {
        reportId: pick(IDS),
        lines: pick(NUMBERS),
        bytes: pick(NUMBERS),
        batches: pick(NUMBERS),
        droppedLines: pick(NUMBERS),
        finished: next() < 0.5,
        ...partial({ lastBatchAt: pick([undefined, '', '2026-01-01T00:00:00Z', '2026-02-29T01:02:03.456Z']) }, 0.3),
      };
      const job = { jobId: pick(IDS), jobName: pick(TEXTS), includesPaths: next() < 0.5 };
      const parameters = {
        createSession: [auth, { ...job, ...partial({ clientVersion: pick([undefined, null, ...TEXTS]) }, 0.3) }],
        refreshToken: [auth, pick(IDS)],
        recordStats: [pick(IDS), stats],
      };
      const url = pick(['https://logs.example', 'https://logs.example/', 'https://logs.example/base//', '', undefined]);
      const prepare = () => {
        apiEnv.SUPPORT_LOGS_URL = url;
      };
      return { dependencies, delays, prepare, parameters: parameters[method] };
    },
    {
      startsAt: NOW,
      reached: {
        createSession: ['Support log streaming is not configured'],
        refreshToken: ['Support log streaming is not configured', 'No open support log session with id 1'],
        recordStats: ['No support log session with id 1'],
      },
    },
  );

  compareServices(
    'TestingGroupService',
    OriginalTestingGroups,
    TestingGroupService,
    (random, method) => {
      const { pick, next } = random;
      const group = { id: pick(IDS), name: pick(TEXTS), description: pick([null, ...TEXTS]) };
      const { dependencies, delays } = unreliable(random, {
        testingGroups: {
          getUsableLink: next() < 0.8 ? group : undefined,
          join: pick(['joined', 'already-member', 'invalid']),
        },
        logger: logger(),
      });
      const token = pick(TEXTS);
      const parameters = { preview: [token], join: [userOf(random), token] };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      normalize: withoutPrivateClasses,
      startsAt: NOW,
      reached: {
        preview: ['This testing group invite is invalid, expired or used up'],
        join: ['This testing group invite is invalid, expired or used up'],
      },
    },
  );
});
