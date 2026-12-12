import { Insertable, Kysely, sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { BackupStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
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
    await db.deleteFrom('emailCampaigns').execute();
    await db.deleteFrom('emailSuppressions').execute();
    await db.deleteFrom('repositories').execute();
    await db.deleteFrom('sessions').execute();
    await db.deleteFrom('connections').execute();
    await db.deleteFrom('userFeatureFlagOverride').execute();
    await db.deleteFrom('users').execute();
    await db.deleteFrom('userAllowlist').execute();
    await db.deleteFrom('inviteCodes').execute();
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
