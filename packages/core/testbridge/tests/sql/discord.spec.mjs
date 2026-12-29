import { env } from '@oracle/env.ts';
import { DiscordRepository as OriginalDiscord } from '@oracle/repositories/discord.repository.ts';
import { DiscordInviteRepository as OriginalInvites } from '@oracle/repositories/discordInvite.repository.ts';
import { DiscordLinkRepository as OriginalLinks } from '@oracle/repositories/discordLink.repository.ts';
import { DiscordRepository } from 'src/repositories/discord.repository.js';
import { DiscordInviteRepository } from 'src/repositories/discordInvite.repository.js';
import { DiscordLinkRepository } from 'src/repositories/discordLink.repository.js';
import { compareRandomRows } from '../../js/randomRows.mjs';

const IDS = ['a', 'b', 'c'];
const TEXTS = ['', 'a', "O'Brien \u{1F600}", '%_\\', '__proto__'];
const DATES = [new Date(0), new Date(1_800_000_000_000)];

const tables = {
  discordInviteBatches: [
    'id',
    'guildId',
    'channelId',
    'messageId',
    'maxClaims',
    'createdByDiscordUserId',
    'createdAt',
    'cancelledAt',
  ],
  discordLinks: [
    'id',
    'userId',
    'discordUserId',
    'discordUsername',
    'createdAt',
    'testerRoleGrantedAt',
    'testerWelcomedAt',
  ],
  discordLinkRequests: ['id', 'code', 'discordUserId', 'discordUsername', 'expiresAt', 'createdAt', 'allowlistId'],
  discordTickets: [
    'id',
    'threadId',
    'staffThreadId',
    'freshdeskTicketId',
    'discordUserId',
    'userId',
    'emailSubscribed',
    'lastMirroredMessageId',
    'lastStaffMirroredMessageId',
    'lastFreshdeskConversationId',
    'closedAt',
    'createdAt',
  ],
  userAllowlist: [
    'id',
    'email',
    'inviteCode',
    'invited',
    'inviteUsed',
    'inviteUsedAt',
    'createdAt',
    'inviteEmailSentAt',
    'discordUserId',
    'batchId',
    'discordUsername',
  ],
};

const COUNTS = ['0', '1', '2', '4', '9007199254740993'];
const VALUES = {
  id: IDS,
  batchId: [null, ...IDS],
  allowlistId: [null, '', ...IDS],
  maxClaims: [0, 1, 2, 5],
  claimed: COUNTS,
  used: COUNTS,
  connectionCount: COUNTS,
  repositoryCount: COUNTS,
  max: [null, ...DATES],
  setBy: ['discord-ticket:t', 'staff', '', 'discord-ticket'],
  value: [true, false],
  invited: [true, false],
  inviteUsed: [true, false, false],
  emailSubscribed: [true, false],
  createdAt: DATES,
  expiresAt: DATES,
  cancelledAt: [null, null, ...DATES],
  ...Object.fromEntries(
    ['closedAt', 'inviteUsedAt', 'inviteEmailSentAt', 'lastSeenAt', 'testerRoleGrantedAt', 'testerWelcomedAt'].map(
      (name) => [name, [null, ...DATES]],
    ),
  ),
  ...Object.fromEntries(
    [
      'messageId',
      'staffThreadId',
      'lastMirroredMessageId',
      'lastStaffMirroredMessageId',
      'lastFreshdeskConversationId',
    ].map((name) => [name, [null, ...TEXTS]]),
  ),
};

const value = (name, { pick }) => pick(VALUES[name] ?? TEXTS);

const none = () => [];
const texts =
  (count) =>
  ({ pick }) =>
    Array.from({ length: count }, () => pick([...IDS, ...TEXTS]));

const linkRequest = ({ pick }) => ({
  code: pick(TEXTS),
  discordUserId: pick(IDS),
  discordUsername: pick(TEXTS),
  expiresAt: pick(DATES),
});

const ticket = ({ pick, partial }) => {
  const all = {
    threadId: pick(IDS),
    staffThreadId: pick([null, 'x', undefined]),
    freshdeskTicketId: pick(IDS),
    discordUserId: pick(IDS),
    userId: pick([null, 'u', undefined]),
    lastMirroredMessageId: pick([null, 'm']),
    lastStaffMirroredMessageId: pick([null, 'm']),
  };
  const { threadId, freshdeskTicketId, discordUserId } = all;
  const given = { ...partial(all, 0.3), threadId, freshdeskTicketId, discordUserId };
  return Object.fromEntries(Object.keys(all).flatMap((key) => (key in given ? [[key, given[key]]] : [])));
};

const ticketUpdate = ({ pick, partial }) =>
  partial(
    {
      emailSubscribed: pick([true, false, undefined]),
      lastMirroredMessageId: pick([null, 'm', undefined]),
      lastStaffMirroredMessageId: pick([null, 'm']),
      lastFreshdeskConversationId: pick([null, 'c']),
      closedAt: pick([null, ...DATES]),
    },
    0.5,
  );

const answers = { tables, value };

for (const isRecycling of [true, false]) {
  describe(`with${isRecycling ? '' : 'out'} recycling`, () => {
    const configured = env.DISCORD_INVITE_RECYCLING_ENABLED;
    beforeAll(() => (env.DISCORD_INVITE_RECYCLING_ENABLED = isRecycling));
    afterAll(() => (env.DISCORD_INVITE_RECYCLING_ENABLED = configured));

    compareRandomRows({
      Original: OriginalDiscord,
      Ported: DiscordRepository,
      ...answers,
      scenarios: {
        createRequest: (random) => [linkRequest(random)],
        getRequestByCode: texts(1),
        deleteExpiredRequests: none,
        consumeInviteRequest: texts(1),
        getLinkByDiscordUserId: texts(1),
        getLinkByUserId: texts(1),
        link: texts(4),
        linkDirect: texts(3),
        updateUsername: texts(2),
        createBatch: ({ pick }) => [
          {
            guildId: pick(TEXTS),
            channelId: pick(TEXTS),
            ...pick([{}, { messageId: undefined }, { messageId: null }, { messageId: 'm' }]),
            maxClaims: pick([0, 3]),
            createdByDiscordUserId: pick(IDS),
          },
        ],
        setBatchMessage: texts(2),
        claimInvite: ({ pick }) => [
          pick(IDS),
          pick(TEXTS),
          pick([null, ...IDS]),
          pick(TEXTS),
          { code: pick(TEXTS), expiresAt: pick(DATES) },
        ],
        listInviteBatches: none,
        getInviteBatch: texts(1),
        createTicket: (random) => [ticket(random)],
        getTicketByThread: texts(1),
        getTicketByFreshdeskId: texts(1),
        listOpenTickets: none,
        updateTicket: (random) => [random.pick(IDS), ticketUpdate(random)],
        grantTicketFeature: texts(3),
        listUngrantedTesters: none,
        listUnwelcomedTesters: none,
        markTesterRoleGranted: ({ pick }) => [pick(IDS), pick([true, false])],
        markTesterWelcomed: texts(1),
        listTicketFeatureGrants: texts(1),
        revokeTicketFeature: texts(2),
        getUserSummary: texts(1),
      },
    });
  });
}

compareRandomRows({
  Original: OriginalInvites,
  Ported: DiscordInviteRepository,
  ...answers,
  scenarios: {
    listClaims: none,
    getClaim: texts(1),
    deleteClaim: texts(2),
    listBatches: none,
    getBatch: texts(1),
    cancelBatch: ({ pick }) => [pick(IDS), pick([true, false])],
  },
});

compareRandomRows({
  Original: OriginalLinks,
  Ported: DiscordLinkRepository,
  ...answers,
  scenarios: { getByUserId: texts(1), link: texts(3), unlink: texts(1) },
});
