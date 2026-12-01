import type { EmailRepository } from '@common/server/email';
import type { LoggerRepository, WideContextRepository } from '@common/server/otel';
import { jest } from '@jest/globals';
import type { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import type { ColumboRepository } from 'src/repositories/columbo.repository.js';
import type { DatabaseRepository } from 'src/repositories/database.repository.js';
import type { DiscordInviteRepository } from 'src/repositories/discordInvite.repository.js';
import type { DiscordLinkRepository } from 'src/repositories/discordLink.repository.js';
import type { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import type { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import type { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import type { FutoBackupsBotRepository } from 'src/repositories/futoBackupsBot.repository.js';
import type { OidcRepository } from 'src/repositories/oidc.repository.js';
import type { SessionRepository } from 'src/repositories/session.repository.js';
import type { UserRepository } from 'src/repositories/user.repository.js';
import type { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';

export type RepositoryInterface<T extends object> = Pick<T, keyof T>;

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

export const newDatabaseRepositoryMock = (): jest.Mocked<RepositoryInterface<DatabaseRepository>> => {
  return {
    shutdown: jest.fn(),
  };
};

export const newOidcRepositoryMock = (): jest.Mocked<RepositoryInterface<OidcRepository>> => {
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
  };
};

export const newUserAllowlistRepositoryMock = (): jest.Mocked<RepositoryInterface<UserAllowlistRepository>> => {
  return {
    list: jest.fn(),
    getByEmail: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    deleteByEmail: jest.fn(),
    oldestStaged: jest.fn(),
  };
};

export const newBillingAccountRepositoryMock = (): jest.Mocked<RepositoryInterface<BillingAccountRepository>> => {
  return {
    getMembership: jest.fn(),
    getMembers: jest.fn(),
    getPendingInvites: jest.fn(),
  };
};

export const newDiscordLinkRepositoryMock = (): jest.Mocked<RepositoryInterface<DiscordLinkRepository>> => {
  return {
    getByUserId: jest.fn(),
    link: jest.fn(),
    unlink: jest.fn(),
  };
};

export const newUserRepositoryMock = (): jest.Mocked<RepositoryInterface<UserRepository>> => {
  return {
    list: jest.fn(),
    get: jest.fn(),
    getBySub: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    hasRepositories: jest.fn(),
  };
};

export const newSessionRepositoryMock = (): jest.Mocked<RepositoryInterface<SessionRepository>> => {
  return {
    delete: jest.fn(),
    deleteByUser: jest.fn(),
    getByUser: jest.fn(),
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

export const newMetricServiceMock = () => ({
  getCounter: jest.fn().mockReturnValue({ add: jest.fn() }),
});

export const newMocks = () => {
  return {
    discordInvite: newDiscordInviteRepositoryMock(),
    bot: newFutoBackupsBotRepositoryMock(),
    columbo: newColumboRepositoryMock(),
    database: newDatabaseRepositoryMock(),
    billingAccount: newBillingAccountRepositoryMock(),
    discordLink: newDiscordLinkRepositoryMock(),
    user: newUserRepositoryMock(),
    session: newSessionRepositoryMock(),
    oidc: newOidcRepositoryMock(),
    email: newEmailRepositoryMock(),
    emailAudience: newEmailAudienceRepositoryMock(),
    emailCampaign: newEmailCampaignRepositoryMock(),
    emailSuppression: newEmailSuppressionRepositoryMock(),
    allowlist: newUserAllowlistRepositoryMock(),
    logger: newLoggerRepositoryMock(),
    wideContext: newWideContextRepositoryMock(),
    metrics: newMetricServiceMock(),
  };
};

export type Mocks = ReturnType<typeof newMocks>;
