import { Insertable, Kysely, sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BackupNotificationFrequency, BackupStatus, TicketAction, WebhookDeliveryStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { AnnouncementTable } from 'src/schema/tables/announcement.table.js';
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
    await db.deleteFrom('announcements').execute();
    await db.deleteFrom('emailSuppressions').execute();
    await db.deleteFrom('storageOfferClaims').execute();
    await db.deleteFrom('storageOffers').execute();
    await db.deleteFrom('billingEntitlements').execute();
    await db.deleteFrom('billingUsageRecords').execute();
    await db.deleteFrom('billingStatements').execute();
    await db.deleteFrom('billingStatusChanges').execute();
    await db.deleteFrom('billingSubscriptions').execute();
    await db.deleteFrom('billingTaxEvidence').execute();
    await db.deleteFrom('billingCustomers').execute();
    await db.deleteFrom('billingProviderEvents').execute();
    await db.deleteFrom('billingAccountMemberHistory').execute();
    await db.deleteFrom('tickets').execute();
    await db.deleteFrom('auditLog').execute();
    await db.deleteFrom('repositoryMeterHistory').execute();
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
    inviteCode = 'TESTCODE99',
    invited = true,
  }: {
    email: string;
    inviteCode?: string;
    invited?: boolean;
  }) => {
    return getDb()
      .insertInto('userAllowlist')
      .values({ email, inviteCode, invited })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createInviteCode: ({
    code,
    name = code,
    maxUses = null,
    expiresAt = null,
    revokedAt = null,
  }: {
    code: string;
    name?: string;
    maxUses?: number | null;
    expiresAt?: Date | null;
    revokedAt?: Date | null;
  }) => {
    return getDb()
      .insertInto('inviteCodes')
      .values({ code, name, maxUses, expiresAt, revokedAt })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  getInviteCodeRedemptions: (inviteCodeId: string) => {
    return getDb().selectFrom('inviteCodeRedemptions').selectAll().where('inviteCodeId', '=', inviteCodeId).execute();
  },

  createTestingGroup: ({
    name = 'Early adopters',
    stage = null,
    flags = [],
  }: Partial<{ name: string; stage: string | null; flags: string[] }> = {}) => {
    return getDb().insertInto('testingGroups').values({ name, stage, flags }).returningAll().executeTakeFirstOrThrow();
  },

  addTestingGroupMember: (testingGroupId: string, userId: string) => {
    return getDb()
      .insertInto('testingGroupMembers')
      .values({ testingGroupId, userId, addedBy: 'test' })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createAnnouncement: (announcement: Partial<Insertable<AnnouncementTable>> = {}) => {
    return getDb()
      .insertInto('announcements')
      .values({
        title: 'Scheduled maintenance',
        body: 'Backups pause for an hour.',
        severity: 'info',
        dismissable: true,
        expiresAt: new Date(Date.now() + 3_600_000),
        createdBy: 'test-admin',
        ...announcement,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createTestingGroupInviteLink: (
    testingGroupId: string,
    {
      token = randomUUID(),
      maxUses = null,
      expiresAt = null,
      revokedAt = null,
    }: Partial<{
      token: string;
      maxUses: number | null;
      expiresAt: Date | null;
      revokedAt: Date | null;
    }> = {},
  ) => {
    return getDb()
      .insertInto('testingGroupInviteLinks')
      .values({ testingGroupId, token, maxUses, expiresAt, revokedAt, createdBy: 'test-admin' })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  getTestingGroupInviteLink: (id: string) => {
    return getDb().selectFrom('testingGroupInviteLinks').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  },

  getTestingGroupMembers: (testingGroupId: string) => {
    return getDb().selectFrom('testingGroupMembers').selectAll().where('testingGroupId', '=', testingGroupId).execute();
  },

  getAllowlistEntry: (email: string) => {
    return getDb().selectFrom('userAllowlist').selectAll().where('email', '=', email).executeTakeFirst();
  },

  createUser: async (name: string = 'foo', email: string = 'user@example.com', sub = 'foo') => {
    const db = getDb();
    const userRepository = new UserRepository(db);
    const sessionRepository = new SessionRepository(db);
    const connectionRepository = new ConnectionRepository(db);
    const cryptoRepository = new CryptoRepository();

    const user = await userRepository.create({
      name,
      email,
      sub,
    });

    const connection = await connectionRepository.getOrCreateDefault(user.id);

    const accessToken = cryptoRepository.randomHex(16);
    const session = await sessionRepository.create({
      userId: user.id,
      accessToken,
    });

    return {
      user,
      session,
      connection,
    };
  },

  createApiTokens: (userId: string, count: number) => {
    return getDb()
      .insertInto('apiTokens')
      .values(
        Array.from({ length: count }, (_, index) => ({
          userId,
          name: `token ${index}`,
          tokenHash: randomUUID(),
          prefix: 'fbt_seeded',
          scopes: ['account:read'],
        })),
      )
      .execute();
  },

  countApiTokens: async (userId: string) => {
    const { count } = await getDb()
      .selectFrom('apiTokens')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('userId', '=', userId)
      .executeTakeFirstOrThrow();
    return Number(count);
  },

  expireApiToken: (id: string) => {
    return getDb()
      .updateTable('apiTokens')
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where('id', '=', id)
      .execute();
  },

  createConnection: (userId: string, type: string, name: string) => {
    const db = getDb();
    return new ConnectionRepository(db).create({ userId, type, name });
  },

  createSession: (userId: string, connectionId: string) => {
    return new SessionRepository(getDb()).create({
      userId,
      connectionId,
      accessToken: new CryptoRepository().randomHex(16),
      kind: 'device',
    });
  },

  createWebSession: (userId: string, accessToken: string) => {
    return new SessionRepository(getDb()).create({ userId, accessToken, kind: 'web' });
  },

  createRepositoryForConnection: (
    userId: string,
    connectionId: string,
    name = 'Connection Repository',
    worm = false,
  ) => {
    const db = getDb();
    return new RepositoryRepository(db).create({ name, worm, userId, connectionId });
  },

  setFeatureOverride: (userId: string, flag: string, value: boolean, setBy = 'test-admin') => {
    return getDb()
      .insertInto('userFeatureFlagOverride')
      .values({ userId, flag, value, setBy })
      .onConflict((oc) => oc.columns(['userId', 'flag']).doUpdateSet({ value, updatedAt: new Date() }))
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  setConnectionBillableBytes: (connectionId: string, billableBytes: number) => {
    return getDb()
      .insertInto('connectionMetrics')
      .values({ connectionId, sizeBytes: billableBytes, objectCount: 1, billableBytes, repositoryCount: 1 })
      .execute();
  },

  expireFamilyInvite: (id: string) => {
    return getDb()
      .updateTable('billingAccountInvites')
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where('id', '=', id)
      .execute();
  },

  countOwnedBillingAccounts: async (ownerId: string) => {
    const rows = await getDb().selectFrom('billingAccounts').select('id').where('ownerId', '=', ownerId).execute();
    return rows.length;
  },

  getFamilyInvites: (email: string) => {
    return getDb().selectFrom('billingAccountInvites').selectAll().where('email', '=', email).execute();
  },

  createFamilyStay: (userId: string, ownerId: string, joinedAt: Date, leftAt: Date | null = null) => {
    return getDb().insertInto('billingAccountMemberHistory').values({ userId, ownerId, joinedAt, leftAt }).execute();
  },

  joinFamily: async (userId: string, ownerId: string) => {
    const billingAccounts = new BillingAccountRepository(getDb());
    const { billingAccountId } = await billingAccounts.getOrCreateMembership(ownerId);
    await billingAccounts.moveMember(userId, billingAccountId);
  },

  liftFamilyWait: (userId: string) => {
    return getDb()
      .updateTable('billingAccountMemberHistory')
      .set({ waitLiftedAt: new Date() })
      .where('userId', '=', userId)
      .execute();
  },

  moveFamilyHistoryBack: async (userId: string, days: number) => {
    await sql`UPDATE "billingAccountMemberHistory" SET "leftAt" = "leftAt" - make_interval(days => ${days}::int) WHERE "userId" = ${userId}`.execute(
      getDb(),
    );
  },

  getMembershipHistory: (userId: string) => {
    return getDb()
      .selectFrom('billingAccountMemberHistory')
      .selectAll()
      .where('userId', '=', userId)
      .orderBy('joinedAt')
      .execute();
  },

  deleteUserBySub: (sub: string) => {
    return getDb().deleteFrom('users').where('sub', '=', sub).execute();
  },

  getUserBySub: (sub: string) => {
    const db = getDb();
    const userRepository = new UserRepository(db);
    return userRepository.getBySub(sub);
  },

  disableUser: async (id: string) => {
    const db = getDb();
    await db.updateTable('users').set({ disabled: true }).where('id', '=', id).execute();
  },

  getUserByAccessToken: (accessToken: string) => {
    const db = getDb();
    const userRepository = new UserRepository(db);
    return userRepository.getByAccessToken(accessToken);
  },

  getSessionsByUserId: (userId: string) => {
    return getDb().selectFrom('sessions').selectAll().where('userId', '=', userId).execute();
  },

  getSessionIds: async () => {
    const sessions = await getDb().selectFrom('sessions').select('id').orderBy('id').execute();
    return sessions.map(({ id }) => id);
  },

  createActiveTicket: (userId: string, repositoryId: string, action: TicketAction) => {
    const crypto = new CryptoRepository();
    return getDb()
      .insertInto('tickets')
      .values({
        token: crypto.randomHex(32),
        oidcState: crypto.randomHex(32),
        oidcCodeVerifier: 'verifier',
        userId,
        repositoryId,
        action,
        validAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  createActiveConnectionTicket: (userId: string, connectionId: string) => {
    const crypto = new CryptoRepository();
    return getDb()
      .insertInto('tickets')
      .values({
        token: crypto.randomHex(32),
        oidcState: crypto.randomHex(32),
        oidcCodeVerifier: 'verifier',
        userId,
        connectionId,
        action: TicketAction.DeleteConnection,
        validAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  },

  enableWriteOnceUncommitted: async (repositoryId: string) => {
    let commit = () => {};
    const committed = new Promise<void>((resolve) => (commit = resolve));
    let markUpdated = () => {};
    const updated = new Promise<void>((resolve) => (markUpdated = resolve));
    const transaction = getDb()
      .transaction()
      .execute(async (trx) => {
        await trx.updateTable('repositories').set({ worm: true }).where('id', '=', repositoryId).execute();
        markUpdated();
        await committed;
      });
    await updated;
    return async () => {
      commit();
      await transaction;
    };
  },

  waitForLockWaiter: async () => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const { rows } = await sql<{ waiting: number }>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()
      `.execute(getDb());
      if (rows[0].waiting > 0) {
        return;
      }
      await sleep(10);
    }
    throw new Error('no query is waiting on a lock');
  },

  expireTicket: (id: string) => {
    return getDb()
      .updateTable('tickets')
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where('id', '=', id)
      .execute();
  },

  getPendingTicket: (repositoryId: string) => {
    return getDb()
      .selectFrom('tickets')
      .selectAll()
      .where('repositoryId', '=', repositoryId)
      .where('validAt', 'is', null)
      .executeTakeFirst();
  },

  getTicketByToken: (token: string) => {
    return getDb().selectFrom('tickets').selectAll().where('token', '=', token).executeTakeFirst();
  },

  getAuditLog: () => {
    return getDb().selectFrom('auditLog').selectAll().execute();
  },

  getRepository: (id: string) => {
    return getDb().selectFrom('repositories').selectAll().where('id', '=', id).executeTakeFirst();
  },

  getRepositorySchedule: (repositoryId: string) => {
    return getDb()
      .selectFrom('repositorySchedules')
      .selectAll()
      .where('repositoryId', '=', repositoryId)
      .executeTakeFirst();
  },

  setRepositorySchedule: async (
    repositoryId: string,
    schedule: {
      cron: string;
      timezone: string;
      updatedAt: Date;
      paused?: boolean;
      overdueSince?: Date | null;
      overdueNotifiedAt?: Date | null;
    },
  ) => {
    const { cron, timezone, paused = false, ...rest } = schedule;
    await getDb()
      .insertInto('repositorySchedules')
      .values({
        repositoryId,
        schedules: [{ cron, timezone }],
        paused,
        graceSeconds: 0,
        ...rest,
      })
      .execute();
  },

  setRepositoryMetrics: async (
    repositoryId: string,
    metrics: {
      lastStarted?: Date;
      lastBackup?: Date;
      lastSuccessfulBackup?: Date;
      lastBackupStatus?: BackupStatus;
    },
  ) => {
    await getDb()
      .insertInto('repositoryMetrics')
      .values({ id: repositoryId, sizeBytes: 0, ...metrics })
      .execute();
  },

  setBackupNotificationDefaults: async (
    userId: string,
    preferences: { onOverdue: boolean; overdueGraceHours: number },
  ) => {
    await getDb()
      .insertInto('backupNotificationPreferences')
      .values({
        userId,
        onSuccess: false,
        onWarning: false,
        onFailure: true,
        frequency: BackupNotificationFrequency.StatusChange,
        ...preferences,
      })
      .onConflict((oc) => oc.column('userId').doUpdateSet(preferences))
      .execute();
  },

  recordSuccessfulBackup: async (repositoryId: string, at: Date) => {
    await getDb()
      .updateTable('repositoryMetrics')
      .set({ lastBackup: at, lastSuccessfulBackup: at, lastBackupStatus: BackupStatus.Complete })
      .where('id', '=', repositoryId)
      .execute();
  },

  addBackupHistory: async (repositoryId: string, backupStatus: BackupStatus, createdAt: Date) => {
    await getDb().insertInto('repositoryMetricsHistory').values({ repositoryId, backupStatus, createdAt }).execute();
  },

  createWebhookEndpoint: (userId: string, eventTypes: string[], url = 'https://hooks.example.com/backups') => {
    return getDb()
      .insertInto('webhookEndpoints')
      .values({ userId, url, eventTypes, secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw' })
      .returning('id')
      .executeTakeFirstOrThrow();
  },

  getWebhookDeliveries: (endpointId: string) => {
    return getDb()
      .selectFrom('webhookDeliveries')
      .selectAll()
      .where('endpointId', '=', endpointId)
      .orderBy('createdAt')
      .execute();
  },

  scheduleWebhookDeliveries: (endpointId: string, nextAttemptAt: Date, deliveryId?: string) => {
    return getDb()
      .updateTable('webhookDeliveries')
      .set({ nextAttemptAt })
      .where('endpointId', '=', endpointId)
      .where('status', '=', WebhookDeliveryStatus.Pending)
      .$if(deliveryId !== undefined, (qb) => qb.where('id', '=', deliveryId!))
      .execute();
  },

  setWebhookPreviousSecretExpiresAt: (endpointId: string, previousSecretExpiresAt: Date) => {
    return getDb()
      .updateTable('webhookEndpoints')
      .set({ previousSecretExpiresAt })
      .where('id', '=', endpointId)
      .execute();
  },

  createWebhookDeliveries: async (endpointId: string, createdAt: string[]) => {
    const rows = await getDb()
      .insertInto('webhookDeliveries')
      .values(
        createdAt.map((timestamp, index) => ({
          endpointId,
          messageId: `msg_seeded_${index}`,
          eventType: 'webhook.test',
          payload: { type: 'webhook.test' },
          status: WebhookDeliveryStatus.Succeeded,
          createdAt: sql<Date>`${timestamp}::timestamptz`,
        })),
      )
      .returning('id')
      .execute();
    return rows.map(({ id }) => id);
  },

  waitFor: async (condition: () => boolean, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for condition');
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  },

  setWebhookFailingSince: (endpointId: string, failingSince: Date, lastFailedAt = new Date()) => {
    return getDb()
      .updateTable('webhookEndpoints')
      .set({ failingSince, lastFailedAt })
      .where('id', '=', endpointId)
      .execute();
  },

  createRepository: async (userId: string, name = 'My Repository', worm = false) => {
    const db = getDb();
    const repositoryRepository = new RepositoryRepository(db);
    const connection = await new ConnectionRepository(db).getOrCreateDefault(userId);

    return await repositoryRepository.create({
      name,
      worm,
      userId,
      siteCode: 'local',
      storageClusterCode: 'local-dev',
      connectionId: connection.id,
    });
  },
};
