import { Kysely, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { createMigrationSchema } from './migrationSchema.js';

describe('AddBilling migration', () => {
  let db: Kysely<DB>;
  let migrator: Migrator;
  let drop: () => Promise<void>;
  let owner: { id: string };
  let member: { id: string };
  let connection: { id: string };
  let repository: { id: string };
  const joinedAt = new Date('2026-12-01T12:00:00.000Z');
  const meteredAt = new Date('2026-12-02T12:00:00.000Z');

  beforeAll(async () => {
    ({ db, migrator, drop } = await createMigrationSchema());
    const before = await migrator.migrateTo('20261201150000-AddBillingAccounts');
    expect(before.error).toBeUndefined();

    const users = new UserRepository(db);
    owner = await users.create({ name: 'owner', email: 'owner@example.com', sub: 'owner' });
    member = await users.create({ name: 'member', email: 'member@example.com', sub: 'member' });
    const account = await db
      .insertInto('billingAccounts')
      .values({ ownerId: owner.id })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('billingAccountMembers')
      .values({ userId: member.id, billingAccountId: account.id, joinedAt })
      .execute();

    const connections = await sql<{ id: string }>`INSERT INTO "connections" ("userId", "type", "name")
      VALUES (${owner.id}, 'restic', 'laptop') RETURNING "id"`.execute(db);
    connection = connections.rows[0];
    repository = await db
      .insertInto('repositories')
      .values({
        userId: owner.id,
        connectionId: connection.id,
        worm: false,
        name: 'laptop',
        siteCode: 'local',
        storageClusterCode: 'local-dev',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await sql`INSERT INTO "repositoryMeterHistory" ("repositoryId", "sizeBytes", "objectCount", "timestamp")
      VALUES (${repository.id}, 1000, 10, ${meteredAt})`.execute(db);

    const after = await migrator.migrateToLatest();
    expect(after.error).toBeUndefined();
  });

  afterAll(async () => {
    await drop();
  });

  it('starts the membership history from the current members', async () => {
    const stays = await db
      .selectFrom('billingAccountMemberHistory')
      .select(['ownerId', 'joinedAt', 'leftAt'])
      .where('userId', '=', member.id)
      .execute();
    expect(stays).toEqual([{ ownerId: owner.id, joinedAt, leftAt: null }]);
  });

  it('fills in the owner and connection of existing meter readings, and keeps them once the repository is deleted', async () => {
    const reading = {
      repositoryId: repository.id,
      userId: owner.id,
      connectionId: connection.id,
      connectionType: 'restic',
      sizeBytes: '1000',
      objectCount: '10',
      timestamp: meteredAt,
    };
    const readings = () =>
      db
        .selectFrom('repositoryMeterHistory')
        .select(['repositoryId', 'userId', 'connectionId', 'connectionType', 'sizeBytes', 'objectCount', 'timestamp'])
        .execute();
    expect(await readings()).toEqual([reading]);

    await db.deleteFrom('repositories').where('id', '=', repository.id).execute();

    expect(await readings()).toEqual([reading]);
  });
});
