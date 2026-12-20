import { Insertable, Kysely, sql, Updateable } from 'kysely';
import { randomUUID } from 'node:crypto';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BackupStatus, BillingNoticeKind, BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingStatementTable } from 'src/schema/tables/billingStatement.table.js';
import { BillingSubscriptionTable } from 'src/schema/tables/billingSubscription.table.js';
import { BillingUsageRecordTable } from 'src/schema/tables/billingUsageRecord.table.js';
import { SupportLogSessionTable } from 'src/schema/tables/supportLogSession.table.js';
import { getKyselyConfig } from 'src/utils/database.js';

let db: Kysely<DB>;

function getDb() {
  if (!db) {
    db = new Kysely(getKyselyConfig());
  }

  return db;
}

export const testUtils = {
  resetDatabase: async () => {
    const db = getDb();
    await db.deleteFrom('importActions').execute();
    await db.deleteFrom('importHeartbeats').execute();
    await db.deleteFrom('importJobs').execute();
    await db.deleteFrom('importScans').execute();
    await db.deleteFrom('announcements').execute();
    await db.deleteFrom('emailCampaigns').execute();
    await db.deleteFrom('emailSuppressions').execute();
    await db.deleteFrom('billingEntitlements').execute();
    await db.deleteFrom('billingUsageRecords').execute();
    await db.deleteFrom('billingStatements').execute();
    await db.deleteFrom('billingStatusChanges').execute();
    await db.deleteFrom('billingProviderEvents').execute();
    await db.deleteFrom('billingSubscriptions').execute();
    await db.deleteFrom('billingCheckouts').execute();
    await db.deleteFrom('billingTaxEvidence').execute();
    await db.deleteFrom('billingCustomers').execute();
    await db.deleteFrom('billingAccountMemberHistory').execute();
    await db.deleteFrom('auditLog').execute();
    await db.deleteFrom('repositories').execute();
    await db.deleteFrom('sessions').execute();
    await db.deleteFrom('connections').execute();
    await db.deleteFrom('userFeatureFlagOverride').execute();
    await db.deleteFrom('users').execute();
    await db.deleteFrom('userAllowlist').execute();
    await db.deleteFrom('inviteCodes').execute();
    await db.deleteFrom('testingGroups').execute();
    await db.deleteFrom('settings').execute();
  },

  createAllowlistEntry: ({
    email,
    inviteCode,
    invited = false,
    inviteEmailSentAt,
    createdAt,
  }: {
    email: string;
    inviteCode?: string;
    invited?: boolean;
    inviteEmailSentAt?: Date;
    createdAt?: Date;
  }) => {
    return getDb()
      .insertInto('userAllowlist')
      .values({
        email,
        inviteCode: inviteCode ?? randomUUID().slice(0, 10).toUpperCase(),
        invited,
        ...(inviteEmailSentAt ? { inviteEmailSentAt } : {}),
        ...(createdAt ? { createdAt } : {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  getAllowlistEntry: (email: string) => {
    return getDb().selectFrom('userAllowlist').selectAll().where('email', '=', email).executeTakeFirst();
  },

  createUser: ({
    name = 'foo',
    email,
    sub,
    disabled = false,
    createdAt,
  }: Partial<{ name: string; email: string; sub: string; disabled: boolean; createdAt: Date }> = {}) => {
    return getDb()
      .insertInto('users')
      .values({
        name,
        email: email ?? `${randomUUID()}@example.test`,
        sub: sub ?? randomUUID(),
        disabled,
        ...(createdAt ? { createdAt } : {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createInviteCodeRedemption: (inviteCodeId: string, userId: string) => {
    return getDb()
      .insertInto('inviteCodeRedemptions')
      .values({ inviteCodeId, userId })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  makeScheduledCampaignsDue: () => {
    return getDb()
      .updateTable('emailCampaigns')
      .set({ scheduledAt: sql<Date>`now() - interval '1 second'` })
      .where('stage', '=', 'scheduled')
      .execute();
  },

  expireCampaignLeases: () => {
    return getDb()
      .updateTable('emailCampaigns')
      .set({ leaseExpiresAt: sql<Date>`now() - interval '1 second'` })
      .execute();
  },

  setFeatureOverride: (userId: string, flag: string, value: boolean) => {
    return getDb()
      .insertInto('userFeatureFlagOverride')
      .values({ userId, flag, value, setBy: 'test' })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createTestingGroup: (name: string, { stage = null, flags = [] }: { stage?: string | null; flags?: string[] }) => {
    return getDb().insertInto('testingGroups').values({ name, stage, flags }).returningAll().executeTakeFirstOrThrow();
  },

  addTestingGroupMember: (testingGroupId: string, userId: string) => {
    return getDb()
      .insertInto('testingGroupMembers')
      .values({ testingGroupId, userId, addedBy: 'test' })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  addEmailSuppression: (email: string, reason: 'bounced' | 'complained') => {
    return getDb()
      .insertInto('emailSuppressions')
      .values({ email, reason, source: 'test' })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createSession: (userId: string, accessToken: string = randomUUID()) => {
    return getDb().insertInto('sessions').values({ userId, accessToken }).returningAll().executeTakeFirstOrThrow();
  },

  createConnection: (
    userId: string,
    { type = 'immich', name = 'Immich' }: Partial<{ type: string; name: string }> = {},
  ) => {
    return getDb()
      .insertInto('connections')
      .values({ userId, type, name, clientName: name })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createRepository: async (
    userId: string,
    {
      name = 'My Repository',
      worm = false,
      connectionId,
    }: Partial<{ name: string; worm: boolean; connectionId: string }> = {},
  ) => {
    const db = getDb();
    if (!connectionId) {
      const connection =
        (await db.selectFrom('connections').selectAll().where('userId', '=', userId).executeTakeFirst()) ??
        (await testUtils.createConnection(userId));
      connectionId = connection.id;
    }
    return db
      .insertInto('repositories')
      .values({ userId, name, worm, connectionId, siteCode: 'local', storageClusterCode: 'local-dev' })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  setRepositoryMetrics: (
    id: string,
    metrics: { sizeBytes: number; lastBackup?: Date; lastBackupStatus?: BackupStatus },
  ) => {
    return getDb()
      .insertInto('repositoryMetrics')
      .values({ id, ...metrics })
      .execute();
  },

  createFamilyStay: (userId: string, ownerId: string, leftAt: Date | null = null) => {
    return getDb()
      .insertInto('billingAccountMemberHistory')
      .values({ userId, ownerId, joinedAt: new Date('2026-09-01'), leftAt })
      .execute();
  },

  joinFamily: async (userId: string, ownerId: string) => {
    const billingAccounts = new BillingAccountRepository(getDb());
    const { billingAccountId } = await billingAccounts.getOrCreateMembership(ownerId);
    await billingAccounts.moveMember(userId, billingAccountId);
  },

  getAuditLog: (userId: string) => {
    return getDb().selectFrom('auditLog').selectAll().where('userId', '=', userId).execute();
  },

  getFamilyStays: (userIds: string[]) => {
    return getDb().selectFrom('billingAccountMemberHistory').selectAll().where('userId', 'in', userIds).execute();
  },

  createBillingCustomer: (userId: string, provider = BillingProviderName.Stripe) => {
    return getDb()
      .insertInto('billingCustomers')
      .values({ userId, provider, providerCustomerId: `cus_${userId}` })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createCheckout: async (userId: string) => {
    const customer = await testUtils.createBillingCustomer(userId);

    return getDb()
      .insertInto('billingCheckouts')
      .values({
        billingCustomerId: customer.id,
        provider: BillingProviderName.Stripe,
        providerCheckoutId: `cs_${userId}`,
        route: BillingRoute.ProviderMerchant,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createSubscription: async (userId: string, provider = BillingProviderName.Stripe) => {
    const db = getDb();
    const customer = await testUtils.createBillingCustomer(userId, provider);
    const now = new Date();

    return db
      .insertInto('billingSubscriptions')
      .values({
        billingCustomerId: customer.id,
        provider,
        providerSubscriptionId: `sub_${userId}`,
        providerPriceId: 'price_1',
        route: BillingRoute.ProviderMerchant,
        status: BillingStatus.Active,
        currency: 'usd',
        startedAt: now,
        currentPeriodStart: now,
        currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000),
        syncedAt: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createStatement: (
    billingSubscriptionId: string,
    providerInvoiceId: string,
    status: string,
    statement: Partial<Insertable<BillingStatementTable>> = {},
  ) =>
    getDb()
      .insertInto('billingStatements')
      .values({
        billingSubscriptionId,
        provider: BillingProviderName.Fake,
        providerInvoiceId,
        status,
        periodStart: new Date('2026-11-01T00:00:00Z'),
        periodEnd: new Date('2026-12-01T00:00:00Z'),
        megabyteMonths: 1,
        subtotal: 1,
        tax: 0,
        total: 1,
        currency: 'usd',
        syncedAt: new Date(),
        ...statement,
      })
      .execute(),

  updateSubscription: (id: string, subscription: Updateable<BillingSubscriptionTable>) =>
    getDb().updateTable('billingSubscriptions').set(subscription).where('id', '=', id).execute(),

  createStatusChange: (billingSubscriptionId: string, toStatus: BillingStatus, changedAt: Date) =>
    getDb()
      .insertInto('billingStatusChanges')
      .values({ billingSubscriptionId, toStatus, reason: 'test', changedAt })
      .execute(),

  createUsageRecord: (
    billingSubscriptionId: string,
    record: Partial<Insertable<BillingUsageRecordTable>> & { day: Date },
  ) =>
    getDb()
      .insertInto('billingUsageRecords')
      .values({
        billingSubscriptionId,
        userIds: [],
        billableBytes: 0,
        megabyteMonths: 0,
        unitAmountDecimal: '0.5',
        currency: 'usd',
        ...record,
      })
      .execute(),

  createBillingNotice: (userId: string, kind: BillingNoticeKind, createdAt: Date) =>
    getDb().insertInto('billingNotices').values({ userId, kind, reference: randomUUID(), createdAt }).execute(),

  createEntitlement: (entitlement: { userId?: string; domain?: string; endsAt?: Date; revokedAt?: Date }) =>
    getDb()
      .insertInto('billingEntitlements')
      .values({ reason: 'test', createdBy: 'admin', ...entitlement })
      .execute(),

  createBillingEvent: (billingSubscriptionId: string) =>
    getDb()
      .insertInto('billingProviderEvents')
      .values({
        provider: BillingProviderName.Stripe,
        providerEventId: `evt_${billingSubscriptionId}`,
        billingSubscriptionId,
        type: 'customer.subscription.updated',
        occurredAt: new Date('2026-12-02T12:00:00Z'),
      })
      .execute(),

  createFailedUsageReport: (billingSubscriptionId: string, userId: string) =>
    getDb()
      .insertInto('billingUsageRecords')
      .values({
        billingSubscriptionId,
        day: new Date('2026-12-01T00:00:00Z'),
        userIds: [userId],
        billableBytes: 1_048_576,
        megabyteMonths: 1,
        unitAmountDecimal: '0.001',
        currency: 'usd',
        reportAttempts: 3,
        lastReportError: 'Stripe is unavailable',
      })
      .execute(),

  createSupportLogSession: (userId: string, session: Partial<Insertable<SupportLogSessionTable>> = {}) => {
    return getDb()
      .insertInto('supportLogSessions')
      .values({ userId, jobId: randomUUID(), jobName: 'repository-backup', includesPaths: false, ...session })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  getUser: (id: string) => {
    return getDb().selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
  },

  getSession: (id: string) => {
    return getDb().selectFrom('sessions').selectAll().where('id', '=', id).executeTakeFirst();
  },
};
