import { UserRepository } from 'src/repositories/user.repository.js';
import { createMigrationSchema } from './migrationSchema.js';

describe('Storage credits migration', () => {
  it('can revert an empty ledger and refuses to discard an issued top-up', async () => {
    const { db, migrator, drop } = await createMigrationSchema();
    try {
      const before = '20261220190000-EditStorageOffers';
      const after = '20261220223000-StorageCredits';
      const up = await migrator.migrateTo(after);
      expect(up.error).toBeUndefined();
      const empty = await migrator.migrateTo(before);
      expect(empty.error).toBeUndefined();
      const restored = await migrator.migrateTo(after);
      expect(restored.error).toBeUndefined();
      const user = await new UserRepository(db).create({ name: 'Owner', email: 'owner@example.org', sub: 'owner' });
      await db
        .insertInto('storageCredits')
        .values({
          userId: user.id,
          source: 'staff',
          reference: 'request',
          createdAt: new Date(),
          createdBy: 'admin',
          reason: 'test',
          megabyteMonths: 500_000,
        })
        .execute();
      const blocked = await migrator.migrateTo(before);
      expect(blocked.error).toMatchObject({ message: expect.stringContaining('Cannot remove storage credits') });
      expect(await db.selectFrom('storageCredits').select('id').execute()).toHaveLength(1);
    } finally {
      await drop();
    }
  });
});
