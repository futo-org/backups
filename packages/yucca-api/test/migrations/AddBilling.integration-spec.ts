import { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { createMigrationSchema } from './migrationSchema.js';

describe('AddBilling migration', () => {
  let db: Kysely<DB>;
  let migrator: Migrator;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, migrator, drop } = await createMigrationSchema());
  });

  afterAll(async () => {
    await drop();
  });

  it('starts the membership history from the current members', async () => {
    const before = await migrator.migrateTo('20261201150000-AddBillingAccounts');
    expect(before.error).toBeUndefined();
    const users = new UserRepository(db);
    const owner = await users.create({ name: 'owner', email: 'owner@example.com', sub: 'owner' });
    const member = await users.create({ name: 'member', email: 'member@example.com', sub: 'member' });
    const joinedAt = new Date('2026-12-01T12:00:00.000Z');
    const account = await db
      .insertInto('billingAccounts')
      .values({ ownerId: owner.id })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('billingAccountMembers')
      .values({ userId: member.id, billingAccountId: account.id, joinedAt })
      .execute();

    const after = await migrator.migrateToLatest();

    expect(after.error).toBeUndefined();
    const stays = await db
      .selectFrom('billingAccountMemberHistory')
      .select(['ownerId', 'joinedAt', 'leftAt'])
      .where('userId', '=', member.id)
      .execute();
    expect(stays).toEqual([{ ownerId: owner.id, joinedAt, leftAt: null }]);
  });
});
