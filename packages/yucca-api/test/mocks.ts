import type { LoggerRepository, WideContextRepository } from '@common/server/otel';
import { jest } from '@jest/globals';
import type { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import type { ConnectionRepository } from 'src/repositories/connection.repository.js';
import type { CryptoRepository } from 'src/repositories/crypto.repository.js';
import type { DatabaseRepository } from 'src/repositories/database.repository.js';
import type { DiscordRepository } from 'src/repositories/discord.repository.js';
import type { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import type { OidcRepository } from 'src/repositories/oidc.repository.js';
import type { RepositoryRepository } from 'src/repositories/repository.repository.js';
import type { SessionRepository } from 'src/repositories/session.repository.js';
import type { SettingsRepository } from 'src/repositories/settings.repository.js';
import type { SupportLogSessionRepository } from 'src/repositories/supportLogSession.repository.js';
import type { TicketRepository } from 'src/repositories/ticket.repository.js';
import type { TopologyRepository } from 'src/repositories/topology.repository.js';
import type { UserRepository } from 'src/repositories/user.repository.js';
import type { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';

export type RepositoryInterface<T extends object> = Pick<T, keyof T>;

export const newBillingAccountRepositoryMock = (): jest.Mocked<RepositoryInterface<BillingAccountRepository>> => {
  return {
    withTransaction: jest.fn(),
    getMembership: jest.fn(),
    lockUser: jest.fn(),
    getOrCreateMembership: jest.fn(),
    lockAccounts: jest.fn(),
    getMembers: jest.fn(),
    countMembers: jest.fn(),
    moveMember: jest.fn(),
    getOrCreateOwnedAccount: jest.fn(),
    deleteAccount: jest.fn(),
    createInvite: jest.fn(),
    getPendingInvites: jest.fn(),
    getPendingInviteByTokenHash: jest.fn(),
    revokePendingInvites: jest.fn(),
    markInviteAccepted: jest.fn(),
    markInviteEmailSent: jest.fn(),
  };
};

export const newCryptoRepositoryMock = (): jest.Mocked<RepositoryInterface<CryptoRepository>> => {
  return {
    randomHex: jest.fn(),
    sha256Hex: jest.fn(),
  };
};

export const newDatabaseRepositoryMock = (): jest.Mocked<RepositoryInterface<DatabaseRepository>> => {
  return {
    runMigrations: jest.fn(),
    shutdown: jest.fn(),
  };
};

export const newDiscordRepositoryMock = (): jest.Mocked<RepositoryInterface<DiscordRepository>> => {
  return {
    createRequest: jest.fn(),
    getRequestByCode: jest.fn(),
    consumeInviteRequest: jest.fn(),
    deleteExpiredRequests: jest.fn(),
    getLinkByDiscordUserId: jest.fn(),
    getLinkByUserId: jest.fn(),
    link: jest.fn(),
    linkDirect: jest.fn(),
    updateUsername: jest.fn(),
    createBatch: jest.fn(),
    setBatchMessage: jest.fn(),
    listInviteBatches: jest.fn(),
    getInviteBatch: jest.fn(),
    claimInvite: jest.fn(),
    createTicket: jest.fn(),
    getTicketByThread: jest.fn(),
    getTicketByFreshdeskId: jest.fn(),
    listOpenTickets: jest.fn().mockResolvedValue([]),
    updateTicket: jest.fn().mockResolvedValue(true),
    grantTicketFeature: jest.fn(),
    listTicketFeatureGrants: jest.fn<DiscordRepository['listTicketFeatureGrants']>().mockResolvedValue([]),
    revokeTicketFeature: jest.fn<DiscordRepository['revokeTicketFeature']>().mockResolvedValue(void 0),
    getUserSummary: jest.fn(),
  };
};

export const newOidcRepositoryMock = (): jest.Mocked<RepositoryInterface<OidcRepository>> => {
  return {
    onModuleInit: jest.fn(),
    authorize: jest.fn(),
    authorizeTicket: jest.fn(),
    callback: jest.fn(),
    callbackTicket: jest.fn(),
    logout: jest.fn(),
    revoke: jest.fn(),
    initiateDeviceCode: jest.fn(),
    pollDeviceCode: jest.fn(),
    deviceFlow: jest.fn(),
  };
};

export const newTicketRepositoryMock = (): jest.Mocked<RepositoryInterface<TicketRepository>> => {
  return {
    create: jest.fn(),
    getPending: jest.fn(),
    getActive: jest.fn(),
    activate: jest.fn(),
    spend: jest.fn(),
    deleteExpired: jest.fn(),
  };
};

export const newSessionRepositoryMock = (): jest.Mocked<RepositoryInterface<SessionRepository>> => {
  return {
    create: jest.fn(),
    delete: jest.fn(),
  };
};

export const newUserRepositoryMock = (): jest.Mocked<RepositoryInterface<UserRepository>> => {
  return {
    withRegistration: jest.fn(),
    create: jest.fn(),
    getByAccessToken: jest.fn(),
    getBySub: jest.fn(),
    getFeatureOverrides: jest.fn().mockResolvedValue([]),
    update: jest.fn(),
  };
};

export const newUserAllowlistRepositoryMock = (): jest.Mocked<RepositoryInterface<UserAllowlistRepository>> => {
  return {
    getByEmail: jest.fn(),
    consumeInviteCode: jest.fn(),
    markUsed: jest.fn(),
  };
};

export const newInviteCodeRepositoryMock = (): jest.Mocked<RepositoryInterface<InviteCodeRepository>> => {
  return {
    claim: jest.fn(),
    recordRedemption: jest.fn(),
  };
};

export const newRepositoryRepositoryMock = (): jest.Mocked<RepositoryInterface<RepositoryRepository>> => {
  return {
    create: jest.fn(),
    get: jest.fn(),
    find: jest.fn(),
    getByUser: jest.fn(),
    update: jest.fn(),
    disableWorm: jest.fn(),
    delete: jest.fn(),
    getByIds: jest.fn(),
    reparent: jest.fn(),
  };
};

export const newConnectionRepositoryMock = (): jest.Mocked<RepositoryInterface<ConnectionRepository>> => {
  return {
    create: jest.fn(),
    getById: jest.fn(),
    getByUser: jest.fn(),
    getDefault: jest.fn(),
    getOrCreateDefault: jest.fn(),
    getInstanceConnections: jest.fn(),
    mergeInto: jest.fn(),
    setClientName: jest.fn(),
    touchLastSeen: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    hasWriteOnceRepositories: jest.fn(),
    deleteWithRepositories: jest.fn(),
  };
};

export const newSettingsRepositoryMock = (): jest.Mocked<RepositoryInterface<SettingsRepository>> => {
  return {
    getAll: jest.fn(),
    get: jest.fn(),
    set: jest.fn(),
    delete: jest.fn(),
  };
};

export const newSupportLogSessionRepositoryMock = (): jest.Mocked<RepositoryInterface<SupportLogSessionRepository>> => {
  return {
    create: jest.fn(),
    getById: jest.fn(),
    addStats: jest.fn(),
  };
};

export const newTopologyRepositoryMock = (): jest.Mocked<RepositoryInterface<TopologyRepository>> => {
  return {
    load: jest.fn(),
    get: jest.fn(),
    getSite: jest.fn(),
    hasSite: jest.fn(),
    hasCluster: jest.fn(),
    getActiveCluster: jest.fn(),
  };
};

export const newLoggerRepositoryMock = (): jest.Mocked<RepositoryInterface<LoggerRepository>> => {
  return {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  };
};

export const newWideContextRepositoryMock = (): jest.Mocked<RepositoryInterface<WideContextRepository>> => ({
  context: {},
  addContext: jest.fn(),
  applyContext: jest.fn(),
  assignContext: jest.fn(),
  setErrorCause: jest.fn(),
});

export const newJwtRepositoryMock = () => ({
  sign: jest.fn(),
  verify: jest.fn(),
});

export const newMetricServiceMock = () => ({
  getCounter: jest.fn().mockReturnValue({ add: jest.fn() }),
  getGauge: jest.fn().mockReturnValue({ record: jest.fn() }),
});

export const newMocks = () => {
  const mocks = {
    billingAccount: newBillingAccountRepositoryMock(),
    connection: newConnectionRepositoryMock(),
    crypto: newCryptoRepositoryMock(),
    database: newDatabaseRepositoryMock(),
    discord: newDiscordRepositoryMock(),
    oidc: newOidcRepositoryMock(),
    ticket: newTicketRepositoryMock(),
    session: newSessionRepositoryMock(),
    user: newUserRepositoryMock(),
    userAllowlist: newUserAllowlistRepositoryMock(),
    inviteCode: newInviteCodeRepositoryMock(),
    repository: newRepositoryRepositoryMock(),
    settings: newSettingsRepositoryMock(),
    supportLogSession: newSupportLogSessionRepositoryMock(),
    topology: newTopologyRepositoryMock(),
    logger: newLoggerRepositoryMock(),
    wideContext: newWideContextRepositoryMock(),
    jwt: newJwtRepositoryMock(),
    metrics: newMetricServiceMock(),
  };
  mocks.user.withRegistration.mockImplementation((_sub, operation) =>
    operation({
      user: mocks.user as never,
      allowlist: mocks.userAllowlist as never,
      inviteCode: mocks.inviteCode as never,
      discord: mocks.discord as never,
      billingAccount: mocks.billingAccount as never,
    }),
  );
  return mocks;
};

export type Mocks = ReturnType<typeof newMocks>;
