import type { EmailRepository } from '@common/server/email';
import type { LoggerRepository, WideContextRepository } from '@common/server/otel';
import { jest } from '@jest/globals';
import type { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import type { ApiTokenRepository } from 'src/repositories/apiToken.repository.js';
import type { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import type { ColumboRepository } from 'src/repositories/columbo.repository.js';
import type { ConnectionRepository } from 'src/repositories/connection.repository.js';
import type { CryptoRepository } from 'src/repositories/crypto.repository.js';
import type { DatabaseRepository } from 'src/repositories/database.repository.js';
import type { DiscordRepository } from 'src/repositories/discord.repository.js';
import type { DiscordInviteRepository } from 'src/repositories/discordInvite.repository.js';
import type { DiscordLinkRepository } from 'src/repositories/discordLink.repository.js';
import type { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import type { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import type { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import type { FutoBackupsBotRepository } from 'src/repositories/futoBackupsBot.repository.js';
import type { GeoIpRepository } from 'src/repositories/geoIp.repository.js';
import type { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import type { OidcRepository } from 'src/repositories/oidc.repository.js';
import type { RepositoryRepository } from 'src/repositories/repository.repository.js';
import type { SessionRepository } from 'src/repositories/session.repository.js';
import type { SettingsRepository } from 'src/repositories/settings.repository.js';
import type { SpeedTestRepository } from 'src/repositories/speedTest.repository.js';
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
    getLatestWaitingDeparture: jest.fn(),
    liftRejoinWait: jest.fn(),
    getPendingInviteByTokenHash: jest.fn(),
    revokePendingInvites: jest.fn(),
    markInviteAccepted: jest.fn(),
    markInviteEmailSent: jest.fn(),
    countBackups: jest.fn(),
    sumBillableBytes: jest.fn(),
    sumBillableBytesByOwner: jest.fn(),
    getLastLeftFamilyAt: jest.fn(),
    getOwnersLeftSince: jest.fn(),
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
    tryWithLock: jest.fn(),
    withLock: jest.fn(),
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

export const newApiTokenRepositoryMock = (): jest.Mocked<RepositoryInterface<ApiTokenRepository>> => {
  return {
    createWithinLimit: jest.fn(),
    getByUser: jest.fn(),
    getByHash: jest.fn(),
    touch: jest.fn(),
    renameOwned: jest.fn(),
    rotateOwned: jest.fn(),
    deleteOwned: jest.fn(),
  };
};

export const newSessionRepositoryMock = (): jest.Mocked<RepositoryInterface<SessionRepository>> => {
  return {
    create: jest.fn(),
    delete: jest.fn(),
    deleteByUser: jest.fn(),
    deleteOwned: jest.fn(),
    deleteOtherWebSessions: jest.fn(),
    getActivityByUser: jest.fn(),
    getByUser: jest.fn(),
    touch: jest.fn(),
  };
};

export const newUserRepositoryMock = (): jest.Mocked<RepositoryInterface<UserRepository>> => {
  return {
    withRegistration: jest.fn(),
    create: jest.fn(),
    getByAccessToken: jest.fn(),
    getById: jest.fn(),
    getBySub: jest.fn(),
    getFeatureOverrides: jest.fn().mockResolvedValue([]),
    getTestingGroupScopes: jest.fn().mockResolvedValue([]),
    update: jest.fn(),
    list: jest.fn(),
    get: jest.fn(),
    delete: jest.fn(),
    hasRepositories: jest.fn(),
    hasOpenBilling: jest.fn(),
    getAllSubs: jest.fn(),
    stats: jest.fn(),
    updateSub: jest.fn(),
    withTransaction: jest.fn(),
  };
};

export const newUserAllowlistRepositoryMock = (): jest.Mocked<RepositoryInterface<UserAllowlistRepository>> => {
  return {
    getByEmail: jest.fn(),
    consumeInviteCode: jest.fn(),
    markUsed: jest.fn(),
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    deleteByEmail: jest.fn(),
    oldestStaged: jest.fn(),
    countInvites: jest.fn(),
  };
};

export const newInviteCodeRepositoryMock = (): jest.Mocked<RepositoryInterface<InviteCodeRepository>> => {
  return {
    claim: jest.fn(),
    recordRedemption: jest.fn(),
    countUses: jest.fn(),
    create: jest.fn(),
    get: jest.fn(),
    isTaken: jest.fn(),
    list: jest.fn(),
    listRedemptions: jest.fn(),
    revoke: jest.fn(),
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
    getAll: jest.fn(),
    getWithOwner: jest.fn(),
    list: jest.fn(),
    recordFinalMeterReadings: jest.fn(),
    siteCodes: jest.fn(),
    statsByConnectionType: jest.fn(),
  };
};

export const newConnectionRepositoryMock = (): jest.Mocked<RepositoryInterface<ConnectionRepository>> => {
  return {
    create: jest.fn(),
    getById: jest.fn(),
    getByUser: jest.fn(),
    getByUserTypeClientName: jest.fn(),
    getOrCreateDefault: jest.fn(),
    touchLastSeen: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    hasWriteOnceRepositories: jest.fn(),
    deleteWithRepositories: jest.fn(),
    getByUserWithRepositoryCounts: jest.fn(),
    getOrCreateByType: jest.fn(),
  };
};

export const newSettingsRepositoryMock = (): jest.Mocked<RepositoryInterface<SettingsRepository>> => {
  return {
    getAll: jest.fn(),
    get: jest.fn(),
    set: jest.fn(),
    delete: jest.fn(),
    list: jest.fn(),
  };
};

export const newGeoIpRepositoryMock = (): jest.Mocked<RepositoryInterface<GeoIpRepository>> => {
  return {
    locate: jest.fn(),
  };
};

export const newSpeedTestRepositoryMock = (): jest.Mocked<RepositoryInterface<SpeedTestRepository>> => {
  return {
    withQueueLock: jest.fn(),
    getById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    getUnfinished: jest.fn(),
    getSlotHolders: jest.fn(),
    getQueue: jest.fn(),
    getLastManualMeasurement: jest.fn(),
    countStarted: jest.fn(),
    hasFullResult: jest.fn(),
    saveUpload: jest.fn(),
    saveDownload: jest.fn(),
    getResult: jest.fn(),
    getResults: jest.fn(),
    getLatestResults: jest.fn(),
    getQueueLengths: jest.fn(),
    deleteFinished: jest.fn(),
  };
};

export const newSupportLogSessionRepositoryMock = (): jest.Mocked<RepositoryInterface<SupportLogSessionRepository>> => {
  return {
    create: jest.fn(),
    getById: jest.fn(),
    addStats: jest.fn(),
    getByUser: jest.fn(),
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

export const newDiscordInviteRepositoryMock = (): jest.Mocked<RepositoryInterface<DiscordInviteRepository>> => {
  return {
    listClaims: jest.fn().mockResolvedValue([]),
    getClaim: jest.fn(),
    deleteClaim: jest.fn().mockResolvedValue('deleted'),
    listBatches: jest.fn().mockResolvedValue([]),
    getBatch: jest.fn(),
    cancelBatch: jest.fn().mockResolvedValue(0),
  };
};

export const newFutoBackupsBotRepositoryMock = (): jest.Mocked<RepositoryInterface<FutoBackupsBotRepository>> => {
  return {
    enabled: true,
    closeDrop: jest.fn().mockResolvedValue(void 0),
  };
};

export const newColumboRepositoryMock = (): jest.Mocked<RepositoryInterface<ColumboRepository>> => {
  return {
    enabled: true,
    startInvestigation: jest.fn().mockResolvedValue('job-1'),
    getInvestigation: jest.fn(),
  };
};

export const newAdminOidcRepositoryMock = (): jest.Mocked<RepositoryInterface<AdminOidcRepository>> => {
  return {
    authorize: jest.fn(),
    callback: jest.fn(),
    logout: jest.fn(),
    onModuleInit: jest.fn(),
    fetchUserInfo: jest.fn(),
  };
};

export const newEmailRepositoryMock = (): jest.Mocked<RepositoryInterface<EmailRepository>> => {
  return {
    isEnabled: jest.fn().mockReturnValue(true),
    send: jest.fn(),
    sendBatch: jest.fn(),
  };
};

export const newEmailAudienceRepositoryMock = (): jest.Mocked<RepositoryInterface<EmailAudienceRepository>> => {
  return {
    allUsers: jest.fn().mockResolvedValue([]),
    usersByIds: jest.fn().mockResolvedValue([]),
    usersByEmails: jest.fn().mockResolvedValue([]),
    usersWithFlag: jest.fn().mockResolvedValue([]),
    usersWithConnectionTypes: jest.fn().mockResolvedValue([]),
    allowlistPending: jest.fn().mockResolvedValue([]),
    pendingInviteCodes: jest.fn().mockResolvedValue(new Map<string, string>()),
  };
};

export const newEmailCampaignRepositoryMock = (): jest.Mocked<RepositoryInterface<EmailCampaignRepository>> => {
  return {
    create: jest.fn(),
    updateDraft: jest.fn().mockResolvedValue(true),
    finalizeDraft: jest.fn().mockResolvedValue(true),
    unschedule: jest.fn().mockResolvedValue(true),
    deleteUnsent: jest.fn().mockResolvedValue(true),
    dueScheduled: jest.fn().mockResolvedValue([]),
    markDispatched: jest.fn().mockResolvedValue(true),
    get: jest.fn(),
    list: jest.fn(),
    listRecipients: jest.fn(),
    claim: jest.fn().mockResolvedValue('lease-1'),
    renew: jest.fn().mockResolvedValue(true),
    release: jest.fn().mockResolvedValue(void 0),
    nextBatch: jest.fn().mockResolvedValue(null),
    recordOutcomes: jest.fn().mockResolvedValue(void 0),
    requeueFailed: jest.fn().mockResolvedValue(void 0),
    complete: jest.fn().mockResolvedValue(void 0),
  };
};

export const newEmailSuppressionRepositoryMock = (): jest.Mocked<RepositoryInterface<EmailSuppressionRepository>> => {
  return {
    list: jest.fn(),
    add: jest.fn(),
    delete: jest.fn().mockResolvedValue(true),
    suppressedAmong: jest.fn().mockResolvedValue(new Set<string>()),
    reasons: jest.fn(),
    remove: jest.fn(),
  };
};

export const newDiscordLinkRepositoryMock = (): jest.Mocked<RepositoryInterface<DiscordLinkRepository>> => {
  return {
    getByUserId: jest.fn(),
    link: jest.fn(),
    unlink: jest.fn(),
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
    adminOidc: newAdminOidcRepositoryMock(),
    apiToken: newApiTokenRepositoryMock(),
    billingAccount: newBillingAccountRepositoryMock(),
    bot: newFutoBackupsBotRepositoryMock(),
    columbo: newColumboRepositoryMock(),
    connection: newConnectionRepositoryMock(),
    crypto: newCryptoRepositoryMock(),
    database: newDatabaseRepositoryMock(),
    discord: newDiscordRepositoryMock(),
    discordInvite: newDiscordInviteRepositoryMock(),
    discordLink: newDiscordLinkRepositoryMock(),
    email: newEmailRepositoryMock(),
    emailAudience: newEmailAudienceRepositoryMock(),
    emailCampaign: newEmailCampaignRepositoryMock(),
    emailSuppression: newEmailSuppressionRepositoryMock(),
    oidc: newOidcRepositoryMock(),
    ticket: newTicketRepositoryMock(),
    session: newSessionRepositoryMock(),
    user: newUserRepositoryMock(),
    userAllowlist: newUserAllowlistRepositoryMock(),
    inviteCode: newInviteCodeRepositoryMock(),
    repository: newRepositoryRepositoryMock(),
    settings: newSettingsRepositoryMock(),
    speedTest: newSpeedTestRepositoryMock(),
    geoIp: newGeoIpRepositoryMock(),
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
