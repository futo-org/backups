import { UserRepository } from 'src/repositories/user.repository.js';
import { createMigrationSchema } from './migrationSchema.js';

describe('Storage grant migrations', () => {
  it('preserves existing terms and refuses to discard grants on downgrade', async () => {
    const { db, migrator, drop } = await createMigrationSchema();
    try {
      const original = '20261219140000-AddBillingStatementPaidAt';
      const quota = '20261219150000-AddBillingEntitlementQuota';
      const terms = '20261219160000-AddEntitlementSubscriptionRequirement';
      const before = await migrator.migrateTo(original);
      expect(before.error).toBeUndefined();
      const user = await new UserRepository(db).create({ name: 'owner', email: 'owner@example.org', sub: 'owner' });
      const audit = { createdBy: 'staff', reason: 'Contributor' };
      await db
        .insertInto('billingEntitlements')
        .values({ ...audit, domain: 'example.org' })
        .execute();

      const upgraded = await migrator.migrateTo(terms);
      expect(upgraded.error).toBeUndefined();
      const grants = () => db.selectFrom('billingEntitlements').selectAll().execute();
      expect(await grants()).toMatchObject([
        { domain: 'example.org', freeGigabytes: null, requiresSubscription: false, keepMinimum: false },
      ]);

      const limited = await db
        .insertInto('billingEntitlements')
        .values({
          ...audit,
          userId: user.id,
          freeGigabytes: 50,
          requiresSubscription: true,
          keepMinimum: true,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const conditional = await migrator.migrateTo(quota);
      expect(conditional.error).toMatchObject({ message: expect.stringContaining('conditional storage grants') });
      expect(await grants()).toContainEqual(limited);

      await db
        .updateTable('billingEntitlements')
        .set({ requiresSubscription: false, keepMinimum: false })
        .where('id', '=', limited.id)
        .execute();
      const unconditional = await migrator.migrateTo(quota);
      expect(unconditional.error).toBeUndefined();
      const restricted = await migrator.migrateTo(original);
      expect(restricted.error).toMatchObject({ message: expect.stringContaining('limited storage grants') });
      expect(await grants()).toContainEqual(expect.objectContaining({ id: limited.id, freeGigabytes: 50 }));

      await db.deleteFrom('billingEntitlements').where('id', '=', limited.id).execute();
      const downgraded = await migrator.migrateTo(original);
      expect(downgraded.error).toBeUndefined();
      expect(await grants()).toMatchObject([{ domain: 'example.org' }]);
    } finally {
      await drop();
    }
  });
});
