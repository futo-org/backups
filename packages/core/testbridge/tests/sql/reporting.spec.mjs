import { AnnouncementRepository as OriginalAnnouncements } from '@oracle/repositories/announcement.repository.ts';
import { BillingDashboardRepository as OriginalDashboard } from '@oracle/repositories/billingDashboard.repository.ts';
import { BillingMetricsRepository as OriginalMetrics } from '@oracle/repositories/billingMetrics.repository.ts';
import { BillingNoticeRepository as OriginalNotices } from '@oracle/repositories/billingNotice.repository.ts';
import { BillingUsageRepository as OriginalUsage } from '@oracle/repositories/billingUsage.repository.ts';
import { EmailAudienceRepository as OriginalAudience } from '@oracle/repositories/emailAudience.repository.ts';
import { EmailCampaignRepository as OriginalCampaigns } from '@oracle/repositories/emailCampaign.repository.ts';
import { EmailSuppressionRepository as OriginalSuppressions } from '@oracle/repositories/emailSuppression.repository.ts';
import { AnnouncementRepository } from 'src/repositories/announcement.repository.js';
import { BillingDashboardRepository } from 'src/repositories/billingDashboard.repository.js';
import { BillingMetricsRepository } from 'src/repositories/billingMetrics.repository.js';
import { BillingNoticeRepository } from 'src/repositories/billingNotice.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { compareRepositories } from '../../js/differential.mjs';

const at = new Date(1000);
const later = new Date(Date.UTC(2026, 1, 29, 5, 6, 7, 89));

const announcement = {
  id: 'a1',
  title: 'Maintenance',
  body: 'Tonight',
  severity: 'info',
  dismissable: true,
  showSignedOut: false,
  linkLabel: null,
  linkUrl: 'https://futo.org',
  expiresAt: later,
  apps: ['web'],
  connectionTypes: [],
  featureFlags: ['a"b\\c'],
  testingGroupIds: [],
  createdBy: 'admin',
  createdAt: at,
  updatedAt: at,
};

const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, createdBy: _createdBy, ...fields } = announcement;

compareRepositories({
  Original: OriginalAnnouncements,
  Ported: AnnouncementRepository,
  rows: [announcement, { ...announcement, id: 'a2', linkLabel: 'More', linkUrl: null }],
  cases: {
    list: [[]],
    get: [['a1']],
    create: [
      [{ ...fields, createdBy: 'admin' }],
      [
        {
          title: 't',
          body: 'b',
          severity: 'info',
          dismissable: false,
          linkLabel: null,
          linkUrl: undefined,
          expiresAt: at,
          createdBy: 'admin',
        },
      ],
      [{ id: 'a9', ...fields, createdBy: 'admin', createdAt: at, updatedAt: later }],
    ],
    update: [
      ['a1', fields],
      ['a1', { title: 'New', linkUrl: null, body: undefined }],
      ['a1', {}],
    ],
    delete: [['a1']],
    listActiveFor: [
      [{ app: 'web', userId: 'u1', enabledFlags: ['billing', 'x,"y"'] }],
      [{ app: 'immich', userId: null, enabledFlags: [] }],
    ],
  },
});

const subscription = {
  id: 's1',
  billingCustomerId: 'c1',
  provider: 'stripe',
  providerSubscriptionId: 'sub_1',
  providerPriceId: 'price_1',
  route: 'self_managed',
  status: 'inactive',
  currency: 'usd',
  startedAt: at,
  currentPeriodStart: at,
  currentPeriodEnd: later,
  cancelAt: null,
  endedAt: later,
  inactiveReason: 'payment_failed',
  billingCountry: null,
  paymentFailedAt: at,
  syncedAt: at,
  createdAt: at,
};

const dashboardRow = {
  subscriptionId: 's1',
  provider: 'stripe',
  providerSubscriptionId: 'sub_1',
  status: 'active',
  inactiveReason: null,
  route: 'provider_merchant',
  currency: 'usd',
  currentPeriodStart: at,
  currentPeriodEnd: later,
  cancelAt: null,
  endedAt: null,
  paymentFailedAt: null,
  userId: 'u1',
  email: 'ada@futo.org',
};

const orphanRow = {
  ...dashboardRow,
  status: 'inactive',
  inactiveReason: 'cancelled',
  cancelAt: at,
  endedAt: later,
  paymentFailedAt: at,
  userId: null,
  email: null,
};

const counted = (...rows) => rows.map((row) => ({ ...row, matching: '9007199254740993' }));

compareRepositories({
  Original: OriginalDashboard,
  Ported: BillingDashboardRepository,
  rows: [{ count: '3' }],
  rowsOf: {
    getSubscriptionCounts: [
      { new: '1', active: '2', pastDue: '3', inactive: '4', paused: '5', cancelling: '6', endedRecently: '7' },
    ],
    getCurrentPeriodUsage: [
      {
        subscriptionId: 's1',
        currency: 'usd',
        funded: null,
        megabyteMonths: '9007199254740993',
        days: '3',
        entitledDays: '0',
        unitAmountDecimal: '0.0005',
      },
      {
        subscriptionId: 's2',
        currency: 'eur',
        funded: '500000',
        megabyteMonths: '1',
        days: '1',
        entitledDays: '1',
        unitAmountDecimal: '1',
      },
    ],
    getStatementTotals: [
      { currency: 'usd', outstanding: null, outstandingCount: '0', paid: '12' },
      { currency: 'eur', outstanding: '-5', outstandingCount: '1', paid: null },
    ],
    getOutstandingStatements: counted(
      {
        providerInvoiceId: 'in_1',
        status: 'open',
        periodStart: at,
        periodEnd: later,
        total: '1200',
        currency: 'usd',
        documentUrl: null,
        paymentFailedAt: null,
        userId: null,
        email: null,
      },
      {
        providerInvoiceId: 'in_2',
        status: 'uncollectible',
        periodStart: at,
        periodEnd: later,
        total: '-1',
        currency: 'eur',
        documentUrl: 'https://stripe.com',
        paymentFailedAt: at,
        userId: 'u1',
        email: 'ada@futo.org',
      },
    ),
    getPaymentFailures: counted({ ...dashboardRow, inactiveSince: null }, { ...orphanRow, inactiveSince: at }),
    getUnreportedUsageSummary: [{ records: '3', stale: '2', failing: '1', oldestDay: at }],
    getUnreportedUsage: counted(
      { ...dashboardRow, days: '2', oldestDay: at, reportAttempts: 3, lastReportError: null },
      { ...orphanRow, days: '1', oldestDay: later, reportAttempts: 0, lastReportError: 'refused' },
    ),
    getCarryCandidates: [dashboardRow, orphanRow],
    getRenewals: counted(dashboardRow, orphanRow),
    getCancellations: counted(dashboardRow, orphanRow),
    getStoppedSubscriptions: [
      { ...dashboardRow, inactiveSince: null },
      { ...orphanRow, inactiveSince: at },
    ],
    getFamilyPayers: [
      { userId: 'u1', ownerId: 'u2' },
      { userId: 'u3', ownerId: 'u2' },
    ],
    getCreditHolderIds: [{ userId: 'u3' }, { userId: 'u1' }],
    getLatestSubscriptions: [
      { ...subscription, userId: 'u1' },
      { ...subscription, id: 's2', userId: null },
    ],
    getLatestNotices: [{ userId: 'u1', kind: 'reminder', createdAt: at }],
    getNoticeCounts: [
      { kind: 'enabled', count: '2' },
      { kind: 'cancellation_ended', count: '1' },
    ],
    getRecentNotices: counted({ id: 'n1', kind: 'payment_paused', createdAt: at, userId: 'u1', email: 'ada@futo.org' }),
  },
  cases: {
    getSubscriptionCounts: [[at]],
    countCustomers: [[]],
    countEntitledUsers: [[at]],
    getCurrentPeriodUsage: [[]],
    getStatementTotals: [[at]],
    getOutstandingStatements: [[50]],
    getPaymentFailures: [[20]],
    getUnreportedUsageSummary: [[at]],
    getUnreportedUsage: [[at, 50]],
    getCarryCandidates: [
      [100, 0],
      [100, 200],
    ],
    getRenewals: [[at, later, 50]],
    getCancellations: [[at, 50]],
    getStoppedSubscriptions: [[at]],
    getFamilyPayers: [[['u1', 'u3']]],
    getCreditHolderIds: [[['u1', 'u3']]],
    getLatestSubscriptions: [[['u1', 'u3']]],
    getLatestNotices: [[['u1']]],
    getNoticeCounts: [[at]],
    getRecentNotices: [[50]],
  },
  silent: {
    getFamilyPayers: [[[]]],
    getCreditHolderIds: [[[]]],
    getLatestSubscriptions: [[[]]],
    getLatestNotices: [[[]]],
  },
});

compareRepositories({
  Original: OriginalMetrics,
  Ported: BillingMetricsRepository,
  rows: [{ count: '3' }],
  rowsOf: {
    countOpenSubscriptionsByState: [
      { status: 'new', inactiveReason: null, pastDue: false, cancelling: true, count: '2' },
      { status: 'inactive', inactiveReason: 'payment_failed', pastDue: true, cancelling: false, count: '1' },
    ],
    countEndedSubscriptions: [
      { inactiveReason: null, count: '1' },
      { inactiveReason: 'cancelled', count: '9' },
    ],
    countUpcoming: [{ renewals: '4', cancellations: '0' }],
    freeStorage: [
      {
        source: 'offer',
        id: 'o1',
        name: 'Beta',
        claims: '3',
        payers: '2',
        granted: '9007199254740993',
        covered: '0',
        stored: '1e3',
      },
      { source: 'direct', id: 'direct', name: 'Direct', claims: 0, payers: 1, granted: 2, covered: 3, stored: 4 },
      { source: 'domain', id: 'domain', name: 'D', claims: null, payers: '', granted: 'x', covered: ' 1 ', stored: 5 },
    ],
    sumOutstandingStatements: [
      { currency: 'usd', status: 'open', count: '2', total: '100' },
      { currency: 'eur', status: 'uncollectible', count: '1', total: null },
    ],
    sumRecentStatements: [{ currency: 'usd', status: 'paid', total: '-7' }],
    getUsageReportingHealth: [{ unreported: '3', failing: '1', oldestCreatedAt: later }],
    storageCredits: [
      { id: 'direct', issued: '9007199254740993', spent: '0', available: '1e3' },
      { available: null, spent: 'x', issued: 7, id: 'o1' },
    ],
    countNoticesByKind: [{ kind: 'reminder', count: '12' }],
    getOpenSubscriptions: [{ id: 's1', currency: 'usd', currentPeriodStart: at, currentPeriodEnd: later }],
  },
  cases: {
    countOpenSubscriptionsByState: [[]],
    countEndedSubscriptions: [[at]],
    countUpcoming: [[at, later]],
    countCustomers: [[]],
    countEntitledUsers: [[at]],
    freeStorage: [
      [at, 5_000_000_000],
      [at, 0],
      [at, 0.5],
    ],
    sumOutstandingStatements: [[]],
    sumRecentStatements: [[at, later]],
    getUsageReportingHealth: [[]],
    storageCredits: [[at]],
    countNoticesByKind: [[at]],
    getOpenSubscriptions: [[]],
  },
});

const usageRecord = {
  id: 'r1',
  billingSubscriptionId: 's1',
  day: new Date(Date.UTC(2026, 1, 28)),
  userIds: ['u1', 'u2'],
  billableBytes: '9007199254740993',
  megabyteMonths: '33',
  unitAmountDecimal: '0.0005',
  currency: 'usd',
  reportedAt: null,
  reportAttempts: 2,
  lastReportError: 'refused',
  createdAt: at,
  entitled: true,
  creditFunded: null,
};

const newUsageRecord = {
  billingSubscriptionId: 's1',
  userIds: ['u1', 'u2'],
  billableBytes: 9_007_199_254_740_991,
  entitled: true,
  megabyteMonths: 33,
  unitAmountDecimal: '0.0005',
  currency: 'usd',
  day: '2026-02-28',
};

const reading = {
  repositoryId: 'r1',
  connectionId: 'c1',
  connectionType: 'restic',
  sizeBytes: '9007199254740993',
  objectCount: '0',
  timestamp: at,
};

compareRepositories({
  Original: OriginalUsage,
  Ported: BillingUsageRepository,
  rows: [
    usageRecord,
    { ...usageRecord, id: 'r2', reportedAt: at, lastReportError: null, userIds: ['u2', 'u3'] },
    ...['0', '-1', '500000', 125_952].map((creditFunded) => ({ ...usageRecord, creditFunded })),
  ],
  rowsOf: {
    getSubscriptionsToRecord: [
      {
        ...subscription,
        userId: 'u1',
        providerCustomerId: 'cus_1',
        statusChanges: [
          { toStatus: 'active', fromStatus: null, changedAt: '2026-01-02T03:04:05.123456+00:00' },
          { toStatus: 'inactive', fromStatus: 'active', changedAt: '2026-01-02T03:04:05.12+00:00' },
          { toStatus: 'new', fromStatus: 'inactive', changedAt: '1969-12-31T23:59:59.999999+00:00' },
        ],
        lastRecordedDay: new Date(Date.UTC(2026, 1, 28)),
      },
      { ...subscription, userId: null, providerCustomerId: 'cus_2', statusChanges: [], lastRecordedDay: null },
    ],
    getFamilyStays: [
      { userId: 'u1', ownerId: 'u2', joinedAt: at, leftAt: null },
      { userId: 'u1', ownerId: 'u2', joinedAt: at, leftAt: later },
    ],
    getFamilyUserIdsDuring: [{ userId: 'u2' }, { userId: 'u3' }],
    getStorageClusterCodes: [{ storageClusterCode: 'local' }, { storageClusterCode: 'eu' }],
    getLatestMeterReadings: [
      { storageClusterCode: 'local', timestamp: at },
      { storageClusterCode: 'eu', timestamp: later },
    ],
    getRepositoryReadings: [reading, { ...reading, repositoryId: 'r2', timestamp: later }],
    getUnreportedUsage: [
      {
        ...usageRecord,
        providerCustomerId: 'cus_1',
        currentPeriodStart: at,
        currentPeriodEnd: later,
        cancelAt: null,
        endedAt: later,
      },
      {
        ...usageRecord,
        creditFunded: '500000',
        providerCustomerId: 'cus_1',
        currentPeriodStart: at,
        currentPeriodEnd: later,
        cancelAt: at,
        endedAt: null,
      },
    ],
  },
  cases: {
    createUsageRecord: [
      [newUsageRecord],
      [{ ...newUsageRecord, userIds: [], reportedAt: null, reportAttempts: 0, lastReportError: undefined }],
      [{ id: 'r9', ...newUsageRecord, reportedAt: at, lastReportError: 'x', createdAt: later }],
    ],
    getSubscriptionsToRecord: [[at]],
    getFamilyStays: [['u1', at]],
    getFamilyUserIdsDuring: [['u1', at, later]],
    getBilledUserIds: [['2026-02-28']],
    getStorageClusterCodes: [[['u1', 'u2']], [[]]],
    getLatestMeterReadings: [[]],
    getRepositoryReadings: [
      [['u1', 'u2'], at, later, new Date(0)],
      [[], at, later, new Date(0)],
    ],
    getUsageRecords: [['s1', '2026-01-01', '2026-02-01']],
    getUnreportedUsage: [[]],
    markUsageReported: [
      [['r1', 'r2'], at],
      [[], at],
    ],
    markUsageReportFailed: [['r1', 'refused']],
  },
});

compareRepositories({
  Original: OriginalNotices,
  Ported: BillingNoticeRepository,
  rows: [
    { userId: 'u1', kind: 'enabled', reference: 'billing', createdAt: at },
    { userId: 'u1', kind: 'reminder', reference: '2026-02-28', createdAt: later },
  ],
  rowsOf: {
    getSubscriptionsToNotify: [
      {
        id: 's1',
        providerSubscriptionId: 'sub_1',
        status: 'inactive',
        inactiveReason: 'cancelled',
        cancelAt: null,
        endedAt: at,
        paymentFailedAt: null,
        userId: 'u1',
        email: 'ada@futo.org',
        wasActive: true,
        inactiveSince: later,
      },
      {
        id: 's2',
        providerSubscriptionId: 'sub_2',
        status: 'new',
        inactiveReason: null,
        cancelAt: later,
        endedAt: null,
        paymentFailedAt: at,
        userId: 'u2',
        email: 'bob@futo.org',
        wasActive: false,
        inactiveSince: null,
      },
    ],
  },
  cases: {
    getNotices: [[['enabled', 'reminder']], [[]]],
    record: [['u1', 'payment_failed', 'in_1', at]],
    getSubscriptionsToNotify: [[at]],
  },
});

const member = { email: 'ada@futo.org', name: 'Ada', userId: 'u1' };
const many = Array.from({ length: 5001 }, (_, index) => `${index}@futo.org`);

compareRepositories({
  Original: OriginalAudience,
  Ported: EmailAudienceRepository,
  rows: [member, { ...member, email: 'BOB@futo.org', userId: 'u2' }],
  rowsOf: {
    allowlistPending: [{ email: 'Carol@futo.org' }],
    pendingInviteCodes: [
      { email: 'carol@futo.org', inviteCode: 'ONE' },
      { email: 'carol@futo.org', inviteCode: 'TWO' },
    ],
  },
  cases: {
    allUsers: [[true], [false]],
    usersByIds: [[['u1', 'u2']]],
    usersByEmails: [[['ada@futo.org', 'bob@futo.org']]],
    usersWithFlag: [
      ['billing', true, ['beta'], true],
      ['billing', true, [], false],
      ['billing', false, ['alpha', 'beta'], true],
      ['billing', false, ['alpha'], false],
      ['billing', false, [], false],
    ],
    usersWithConnectionTypes: [
      [['immich', 'restic'], true],
      [['immich'], false],
      [[], false],
    ],
    allowlistPending: [[]],
    pendingInviteCodes: [[['carol@futo.org']], [many]],
  },
  silent: { usersByIds: [[[]]], usersByEmails: [[[]]], pendingInviteCodes: [[[]]] },
});

const audience = {
  allUsers: true,
  includeDisabled: false,
  userIds: ['u1'],
  emails: [],
  featureFlags: ['billing'],
  connectionTypes: [],
  allowlistPending: false,
};

const campaign = {
  id: 'c1',
  stage: 'dispatched',
  category: 'marketing',
  subject: 'Hello',
  markdown: '# Hi',
  preview: null,
  audience,
  createdBy: 'admin',
  recipientCount: 2,
  createdAt: at,
  scheduledAt: null,
  startedAt: at,
  updatedAt: at,
  revision: 3,
  completedAt: null,
  leaseOwner: null,
  leaseExpiresAt: null,
  leased: false,
  pendingCount: 1,
  sentCount: 1,
  failedCount: 0,
  suppressedCount: 0,
};

const campaigns = ['c1', 'c2', 'c3'].map((id) => ({ ...campaign, id }));

const recipient = {
  id: 'r1',
  email: 'ada@futo.org',
  name: 'Ada',
  userId: 'u1',
  status: 'sent',
  error: null,
  sentAt: at,
};

const pending = { id: 'r1', email: 'ada@futo.org', name: 'Ada', inviteCode: null, batchKey: null };

const onlyUnclaimedRecipients = (sql) =>
  sql.includes('"batchKey" is not null') ? [] : [pending, { ...pending, id: 'r2', inviteCode: 'CODE' }];

const emptyBatchKeys = (sql) => (sql.includes('"batchKey" = ') ? [] : [{ ...pending, batchKey: '' }]);

const recipients = [
  { email: 'ada@futo.org', name: 'Ada', userId: 'u1', inviteCode: null },
  { email: 'bob@futo.org', name: '', userId: null, inviteCode: 'CODE' },
];

const draft = { subject: 'Hi', markdown: '# Hi', preview: null, category: 'marketing', audience };

const sentCampaign = {
  stage: 'scheduled',
  scheduledAt: later,
  startedAt: null,
  category: 'transactional',
  subject: 'Hi',
  markdown: '# Hi',
  preview: 'Soon',
  audience,
  createdBy: 'admin',
  recipientCount: 2,
};

const recipientsOf = (count) => many.slice(0, count).map((email) => ({ ...recipients[1], email }));

compareRepositories({
  Original: OriginalCampaigns,
  Ported: EmailCampaignRepository,
  rows: campaigns,
  rowsOf: {
    listRecipients: [recipient, { ...recipient, id: 'r2', userId: null, status: 'failed', error: 'x', sentAt: null }],
    nextBatch: [{ ...pending, batchKey: 'key' }],
  },
  answers: { nextBatch: [onlyUnclaimedRecipients, emptyBatchKeys] },
  cases: {
    create: [
      [sentCampaign, recipients],
      [{ ...sentCampaign, stage: 'dispatched', scheduledAt: null, startedAt: at }, recipientsOf(1000)],
      [sentCampaign, recipientsOf(2001)],
      [{ ...draft, stage: 'draft', createdBy: 'admin', recipientCount: 0 }, []],
      [{ ...draft, category: null, stage: 'draft', createdBy: 'admin', recipientCount: 0 }, []],
      [{ ...draft, stage: 'draft', createdBy: 'admin', recipientCount: 0, scheduledAt: later, startedAt: at }, []],
    ],
    updateDraft: [
      ['c1', draft],
      ['c1', { subject: 'Only', preview: undefined, category: null }],
      ['c1', { audience: null }],
      ['c1', {}],
    ],
    finalizeDraft: [
      ['c1', recipients, { stage: 'scheduled', scheduledAt: later, revision: 3 }],
      ['c1', [], { stage: 'dispatched', scheduledAt: null, revision: 0 }],
    ],
    unschedule: [['c1']],
    deleteUnsent: [['c1']],
    dueScheduled: [[20]],
    markDispatched: [['c1']],
    get: [['c1']],
    list: [
      [{ limit: 2 }],
      [{ limit: 3, cursor: undefined, stage: undefined }],
      [{ limit: 50, cursor: 'c9', stage: 'draft' }],
      [{ limit: 1, cursor: 'c9' }],
      [{ limit: 0, stage: 'scheduled' }],
      [{ limit: Number.NaN }],
    ],
    listRecipients: [
      ['c1', { limit: 1 }],
      ['c1', { limit: 2, cursor: undefined, status: undefined }],
      ['c1', { limit: 50, cursor: 'r9', status: 'failed' }],
      ['c1', { limit: 1, cursor: 'r9' }],
      ['c1', { limit: 0, status: 'pending' }],
    ],
    claim: [['c1', 120]],
    renew: [['c1', 'owner', 120]],
    release: [['c1', 'owner']],
    nextBatch: [
      ['c1', 100, ['unsubscribed', 'complained', 'bounced']],
      ['c1', 100, []],
    ],
    recordOutcomes: [
      [
        [
          { id: 'r1', providerMessageId: 'm1' },
          { id: 'r2', providerMessageId: 'm2' },
        ],
        [
          { id: 'r3', error: '429: slow', keepBatch: true },
          { id: 'r4', error: '422: bad', keepBatch: false },
        ],
        ['CODE', 'OTHER'],
      ],
      [[], []],
      [[{ id: 'r1', providerMessageId: 'm1' }], [], []],
    ],
    requeueFailed: [['c1']],
    complete: [['c1']],
  },
});

const suppression = {
  id: 's1',
  email: 'ada@futo.org',
  reason: 'bounced',
  source: 'admin',
  detail: null,
  createdAt: at,
};

compareRepositories({
  Original: OriginalSuppressions,
  Ported: EmailSuppressionRepository,
  rows: [suppression, { ...suppression, id: 's2', reason: 'complained', detail: 'spam' }],
  cases: {
    list: [
      [{ limit: 1 }],
      [{ limit: 2, cursor: undefined, q: undefined }],
      [{ limit: 50, cursor: 's9', q: 'ADA' }],
      [{ limit: 50, q: String.raw`İ50%_\x$&` }],
      [{ limit: 0, q: '' }],
    ],
    add: [
      ['Ada@FUTO.org', 'bounced', 'webhook'],
      ['İ@futo.org', 'complained', 'webhook', 'spam'],
      ['ada@futo.org', 'complained', 'webhook', null],
      ['ada@futo.org', 'bounced', 'webhook', ''],
    ],
    remove: [
      ['Ada@FUTO.org', ['unsubscribed', 'complained']],
      ['ada@futo.org', []],
    ],
    delete: [['s1']],
    reasons: [['Ada@FUTO.org']],
    suppressedAmong: [
      [['ada@futo.org', 'Bob@futo.org'], ['bounced']],
      [many, ['bounced', 'complained']],
    ],
  },
  silent: {
    suppressedAmong: [
      [[], ['bounced']],
      [['ada@futo.org'], []],
    ],
  },
});
