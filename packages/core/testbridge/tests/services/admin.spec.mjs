import { AllowlistService as OriginalAllowlist } from '@oracle/services/admin/allowlist.service.ts';
import { AnnouncementService as OriginalAnnouncements } from '@oracle/services/admin/announcement.service.ts';
import { ColumboService as OriginalColumbo } from '@oracle/services/admin/columbo.service.ts';
import { DiscordInviteService as OriginalDiscordInvites } from '@oracle/services/admin/discordInvite.service.ts';
import { FeaturesService as OriginalFeatures } from '@oracle/services/admin/features.service.ts';
import { InviteCodeService as OriginalInviteCodes } from '@oracle/services/admin/inviteCode.service.ts';
import { SessionService as OriginalSessions } from '@oracle/services/admin/session.service.ts';
import { SettingsService as OriginalSettings } from '@oracle/services/admin/settings.service.ts';
import { StatsService as OriginalStats } from '@oracle/services/admin/stats.service.ts';
import { AllowlistService } from 'src/services/admin/allowlist.service.js';
import { AnnouncementService } from 'src/services/admin/announcement.service.js';
import { ColumboService } from 'src/services/admin/columbo.service.js';
import { DiscordInviteService } from 'src/services/admin/discordInvite.service.js';
import { FeaturesService } from 'src/services/admin/features.service.js';
import { InviteCodeService } from 'src/services/admin/inviteCode.service.js';
import { SessionService } from 'src/services/admin/session.service.js';
import { SettingsService } from 'src/services/admin/settings.service.js';
import { StatsService } from 'src/services/admin/stats.service.js';
import { stopDate } from '../../js/clock.mjs';
import {
  authOf,
  compareServices,
  COUNTS,
  DATES,
  EMAILS,
  getter,
  IDS,
  immediate,
  inTurn,
  logger,
  NUMBERS,
  TEXTS,
  unreliable,
} from './harness.mjs';

const NOW = Date.UTC(2026, 6, 31, 12, 34, 56, 789);
const FLAGS = ['connection-restic', 'families', 'billing', 'unknown', '', 'toString', '__proto__'];
const GENERATED_CODE = /^[0-9A-HJKMNP-TV-Z]{10}$/;

// The codes come from the random source of each side.
const withoutGeneratedCodes = (seen) => {
  if (Array.isArray(seen)) {
    return seen.map((item) => withoutGeneratedCodes(item));
  }
  if (seen?.constructor === Object) {
    return Object.fromEntries(Object.entries(seen).map(([key, item]) => [key, withoutGeneratedCodes(item)]));
  }
  return typeof seen === 'string' ? seen.replaceAll(/(?<=^|code=)[0-9A-HJKMNP-TV-Z]{10}$/g, 'GENERATED') : seen;
};

beforeAll(() => stopDate(NOW));

describe('admin services', () => {
  it('replaces only what a generator writes', () => {
    expect(withoutGeneratedCodes(['0123456789', 'ABCDEFGHJI'])).toEqual(['GENERATED', 'ABCDEFGHJI']);
    expect('ZZZZZZZZZZ').toMatch(GENERATED_CODE);
  });

  compareServices(
    'AllowlistService',
    OriginalAllowlist,
    AllowlistService,
    (random, method) => {
      const { pick, list, next } = random;
      const entry = (overrides = {}) => ({
        id: pick(IDS),
        email: pick([...EMAILS, null, '']),
        inviteCode: pick(['CODE', 'a&b <c>']),
        invited: next() < 0.4,
        inviteUsed: next() < 0.5,
        inviteUsedAt: pick([null, ...DATES]),
        createdAt: pick(DATES),
        inviteEmailSentAt: next() < 0.3 ? pick(DATES) : null,
        discordUserId: pick([null, ...IDS]),
        batchId: pick([null, 'b']),
        discordUsername: pick([null, ...TEXTS]),
        ...overrides,
      });
      const { dependencies, delays } = unreliable(random, {
        allowlist: {
          list: { items: list(3, () => entry()), nextCursor: pick([null, 'next', '']) },
          getByEmail: () => pick([undefined, undefined, entry()]),
          create: ({ email, invited }) => entry({ email, invited }),
          deleteByEmail: pick([undefined, { id: 'x' }]),
          update: (id, change) => entry({ id, ...change }),
          oldestStaged: list(4, () => entry({ invited: false })),
        },
        email: {
          sendBatch: (messages) =>
            messages.map(({ to }) => ({ to, errorCode: pick([0, 0, 1, 422]), message: pick(TEXTS) })),
        },
        logger: logger(),
      });
      const parameters = {
        list: [random.partial({ cursor: pick(IDS), limit: pick(['1', '100', '0', '']) }, 0.4)],
        add: [{ email: pick(EMAILS), ...random.partial({ staged: pick([true, false, undefined]) }, 0.4) }],
        remove: [pick(EMAILS)],
        invite: [{ emails: list(4, () => pick(EMAILS)) }],
        inviteBatch: [{ count: pick(NUMBERS) }],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      normalize: withoutGeneratedCodes,
      reached: { add: ['Email is already on the allowlist'], remove: ['Email is not on the allowlist'] },
    },
  );

  compareServices(
    'AnnouncementService',
    OriginalAnnouncements,
    AnnouncementService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const usually = (value, others) => (next() < 0.8 ? value : pick(others));
      const linked = pick([
        [null, null],
        ['More', 'https://futo.org'],
        ['More', 'https://futo.org'],
        [null, 'x'],
        ['', null],
      ]);
      const targeted = next() < 0.6;
      const knownFlags = () => list(3, () => usually(pick(['families', 'billing']), FLAGS));
      const fields = () => ({
        title: pick(TEXTS),
        body: pick(TEXTS),
        severity: pick(['info', 'success', 'warning', 'danger']),
        dismissable: next() < 0.5,
        showSignedOut: next() < 0.4,
        linkLabel: linked[0],
        linkUrl: linked[1],
        expiresAt: usually(new Date(NOW + pick([1, 1000])), [new Date(NOW), new Date(NOW - 1)]),
        apps: list(3, () => pick(['web', 'immich', 'macos'])),
        connectionTypes: targeted ? list(3, () => pick(['immich', 'restic'])) : [],
        featureFlags: targeted ? knownFlags() : [],
        testingGroupIds: targeted ? list(3, () => pick(['g1', 'g2', 'g3'])) : [],
      });
      const row = (severity = pick(['info', 'legacy'])) => ({
        id: pick(IDS),
        ...fields(),
        severity,
        createdBy: pick(TEXTS),
        createdAt: pick(DATES),
        updatedAt: pick(DATES),
        extra: pick([1, undefined, { deep: [null] }]),
      });
      const isPresent = next() < 0.85;
      const known = pick([['g1', 'g2', 'g3'], ['g1', 'g2', 'g3'], ['g1'], []]);
      const { dependencies, delays } = unreliable(random, {
        announcements: {
          list: list(3, () => row()),
          get: isPresent ? row() : undefined,
          create: row(),
          update: next() < 0.9 ? row() : undefined,
          delete: isPresent,
        },
        testingGroups: { existingIds: (ids) => ids.filter((id) => known.includes(id)) },
        logger: logger(),
      });
      const auth = authOf(random);
      const id = pick(IDS);
      const parameters = {
        list: [],
        get: [id],
        create: [auth, fields()],
        update: [
          auth,
          id,
          partial({ ...fields(), title: pick(['new', undefined]), linkUrl: pick([undefined, null, 'y']) }, 0.6),
        ],
        delete: [auth, id],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      reached: {
        get: ['No announcement with id 1'],
        create: [
          'expiresAt must be in the future',
          'linkLabel and linkUrl must be set together',
          'Unknown feature flags: unknown',
          'Unknown testing groups: g2',
          'Announcements that target connection types, feature flags or testing groups cannot be shown to signed-out visitors',
        ],
        update: ['linkLabel and linkUrl must be set together', 'No announcement with id 2'],
        delete: ['No announcement with id 1'],
      },
    },
  );

  compareServices(
    'ColumboService',
    OriginalColumbo,
    ColumboService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const job = {
        id: pick(IDS),
        status: pick(['running', 'done', 'failed']),
        ...partial(
          {
            note: pick(TEXTS),
            queries: list(3, () => pick(TEXTS)),
            error: pick(TEXTS),
            toolCalls: pick(NUMBERS),
            promptTokens: pick(NUMBERS),
            completionTokens: pick(NUMBERS),
          },
          0.3,
        ),
      };
      const { dependencies, delays } = unreliable(random, {
        columbo: {
          enabled: getter(next() < 0.85),
          startInvestigation: pick(IDS),
          getInvestigation: next() < 0.8 ? job : null,
        },
        users: { get: { id: '1' } },
      });
      const parameters = {
        startInvestigation: [{ userId: pick(IDS), prompt: pick(TEXTS) }],
        getInvestigation: [pick(IDS)],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      reached: {
        startInvestigation: ['COLUMBO_URL is not configured', 'No user with id 1'],
        getInvestigation: ['COLUMBO_URL is not configured', 'No investigation with id 1'],
      },
    },
  );

  compareServices(
    'DiscordInviteService',
    OriginalDiscordInvites,
    DiscordInviteService,
    (random, method) => {
      const { pick, list, next } = random;
      const claim = () => ({
        id: pick(IDS),
        email: null,
        inviteCode: 'SECRET',
        invited: true,
        inviteUsed: next() < 0.3,
        inviteUsedAt: pick([null, ...DATES]),
        createdAt: pick(DATES),
        inviteEmailSentAt: null,
        discordUserId: pick([null, ...IDS]),
        batchId: pick([null, 'b']),
        discordUsername: pick([null, ...TEXTS]),
      });
      const batch = () => ({
        id: pick(IDS),
        guildId: 'g',
        channelId: pick(IDS),
        messageId: pick([null, '', 'm', 'm']),
        maxClaims: pick(NUMBERS),
        createdByDiscordUserId: pick(IDS),
        createdAt: pick(DATES),
        cancelledAt: pick([null, ...DATES]),
        claimed: pick([...COUNTS, ...NUMBERS]),
        used: pick([...COUNTS, null]),
        extra: 'x',
      });
      const batches = [next() < 0.9 ? batch() : undefined, next() < 0.9 ? batch() : undefined];
      const { dependencies, delays } = unreliable(
        random,
        {
          invites: {
            listClaims: list(3, claim),
            getClaim: next() < 0.85 ? claim() : undefined,
            deleteClaim: pick(['deleted', 'linked', 'used']),
            listBatches: list(3, batch),
            getBatch: inTurn(batches),
            cancelBatch: pick(NUMBERS),
          },
          bot: { enabled: getter(next() < 0.8), closeDrop: undefined },
          logger: logger(),
        },
        0.12,
      );
      const parameters = {
        listClaims: [],
        revokeClaim: [pick(IDS)],
        listBatches: [],
        cancelBatch: [pick(IDS), next() < 0.5],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      reached: {
        revokeClaim: [
          'No invite claim for Discord user 1',
          'Invite already redeemed — manage the account (disable / unlink-discord) instead',
          'Discord account is already linked — manage the account (disable / unlink-discord) instead',
        ],
        cancelBatch: ['No invite batch with id 1', "Cannot read properties of undefined (reading 'id')"],
      },
    },
  );

  compareServices(
    'FeaturesService',
    OriginalFeatures,
    FeaturesService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const override = () => ({
        id: pick(IDS),
        userId: pick(IDS),
        flag: pick(FLAGS),
        value: next() < 0.5,
        setBy: pick(TEXTS),
        reason: pick([null, ...TEXTS]),
        createdAt: pick(DATES),
        updatedAt: pick(DATES),
        extra: pick(TEXTS),
      });
      const group = () => ({
        id: pick(IDS),
        name: pick(TEXTS),
        stage: pick([null, 'experimental', 'beta', 'ga', 'other']),
        flags: list(3, () => pick(FLAGS)),
        joinedAt: pick(DATES),
      });
      const { dependencies, delays } = unreliable(random, {
        logger: logger(),
        wideContext: { assignContext: immediate(undefined) },
        featureFlags: {
          countsByFlag: list(5, () => ({ flag: pick(FLAGS), count: pick([...COUNTS, ...NUMBERS]) })),
          getByUser: list(4, override),
          upsert: override(),
          delete: undefined,
          listByFlag: list(3, () => {
            const { userId, value, setBy, reason, updatedAt } = override();
            return { userId, email: pick(EMAILS), value, setBy, reason, updatedAt };
          }),
          usersWithoutOverride: list(3, () => ({ id: pick(IDS), email: pick(EMAILS) })),
        },
        testingGroups: { listForUser: list(3, group) },
      });
      const auth = authOf(random);
      const flag = next() < 0.7 ? 'families' : pick(FLAGS);
      const parameters = {
        list: [],
        getForUser: [pick(IDS)],
        set: [auth, pick(IDS), flag, { value: next() < 0.5, ...partial({ reason: pick([...TEXTS, undefined]) }, 0.4) }],
        clear: [auth, pick(IDS), flag],
        listUsers: [flag],
        enableBatch: [auth, flag, { count: pick(NUMBERS) }],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      reached: Object.fromEntries(
        ['set', 'listUsers', 'enableBatch'].map((method) => [method, ["Unknown feature flag 'toString'"]]),
      ),
    },
  );

  compareServices(
    'InviteCodeService',
    OriginalInviteCodes,
    InviteCodeService,
    (random, method) => {
      const { pick, list, next, partial } = random;
      const inviteCode = (overrides = {}) => ({
        id: pick(IDS),
        code: pick(['CODE', 'a&b =c+', ...TEXTS]),
        name: pick(TEXTS),
        maxUses: pick([null, ...NUMBERS]),
        expiresAt: pick([null, ...DATES]),
        revokedAt: pick([null, ...DATES]),
        createdAt: pick(DATES),
        uses: pick(COUNTS),
        ...overrides,
      });
      const { dependencies, delays } = unreliable(random, {
        inviteCodes: {
          list: list(4, () => inviteCode()),
          get: inTurn([next() < 0.9 ? inviteCode() : undefined, next() < 0.9 ? inviteCode() : undefined]),
          listRedemptions: list(3, () => ({
            userId: pick([null, ...IDS]),
            email: pick([null, ...EMAILS]),
            createdAt: pick(DATES),
          })),
          isTaken: next() < 0.15,
          create: next() < 0.9 ? ({ name, code }) => inviteCode({ name, code }) : undefined,
          revoke: undefined,
        },
      });
      const optional = { code: 'ABC-DEF', maxUses: pick(NUMBERS), expiresAt: pick([...DATES, undefined]) };
      const parameters = {
        list: [],
        get: [pick(IDS)],
        create: [{ name: pick(TEXTS), ...partial(optional, 0.4) }],
        revoke: [pick(IDS)],
      };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      normalize: withoutGeneratedCodes,
      reached: {
        get: ['No invite code with id 1'],
        create: [
          'An invite code with this name or code already exists',
          "Cannot read properties of undefined (reading 'code')",
        ],
        revoke: ['No invite code with id 2'],
      },
    },
  );

  compareServices('SessionService', OriginalSessions, SessionService, (random) => {
    const { pick, list } = random;
    const { dependencies, delays } = unreliable(
      random,
      {
        sessions: {
          getByUser: list(4, () => ({ id: pick(IDS), userId: pick(IDS) })),
          delete: undefined,
          deleteByUser: undefined,
        },
      },
      0.2,
    );
    return { dependencies, delays, parameters: [pick(IDS)] };
  });

  compareServices(
    'SettingsService',
    OriginalSettings,
    SettingsService,
    (random, method) => {
      const { pick, list, next } = random;
      const values = [
        {},
        { restic_pack_size_mib: 16 },
        { restic_pack_size_mib: 129, connections_math: 'cores *' },
        { restic_pack_size_mib: 0.5 },
        { restic_pack_size_mib: '16', unknown: 1, other: 2 },
        { connections_math: 'min(cores, 8)' },
        { connections_math: undefined, restic_pack_size_mib: 128 },
        { connections_math: null },
        [],
        null,
        undefined,
        'text',
        5,
      ];
      const entry = () => ({
        scope: pick(['global', ...TEXTS]),
        value: pick([{}, { a: [1, null] }]),
        updatedAt: pick(DATES),
      });
      const { dependencies, delays } = unreliable(random, {
        settings: { list: list(3, entry), set: entry(), delete: undefined },
        topology: { hasSite: immediate(next() < 0.7), hasCluster: immediate(next() < 0.7) },
      });
      const scope = pick(['global', 'site:a-1', 'cluster:b', 'site:', 'site:A', 'Global', '', 'site:a:b', 'other:a']);
      const parameters = { list: [], set: [scope, pick(values)], delete: [scope] };
      return { dependencies, delays, parameters: parameters[method] };
    },
    {
      reached: {
        set: [
          "Invalid scope 'Global' (expected 'global', 'site:<code>' or 'cluster:<code>')",
          "Unknown site 'a-1'",
          "Unknown cluster 'b'",
          'Bad Request Exception',
        ],
        delete: ["Unknown site 'a-1'", "Unknown cluster 'b'"],
      },
    },
  );

  compareServices('StatsService', OriginalStats, StatsService, (random) => {
    const { pick, list } = random;
    const { dependencies, delays } = unreliable(random, {
      users: {
        stats: {
          total: pick(COUNTS),
          disabled: pick(COUNTS),
          createdLastWeek: pick(COUNTS),
          createdLastMonth: pick(COUNTS),
        },
      },
      repositories: {
        statsByConnectionType: list(4, () => ({
          connectionType: pick(['immich', 'restic']),
          count: pick(COUNTS),
          sizeBytes: pick(COUNTS),
        })),
        siteCodes: list(3, () => ({ siteCode: pick(TEXTS) })),
      },
    });
    return {
      dependencies,
      delays,
      parameters: [],
      prepare: () => stopDate(pick([NOW, Date.UTC(2024, 2, 31), Date.UTC(2026, 2, 29, 1, 30), Date.UTC(2027, 0, 1)])),
    };
  });
});
