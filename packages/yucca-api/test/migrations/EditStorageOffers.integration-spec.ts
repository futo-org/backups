import { StorageOfferRepository } from 'src/repositories/storageOffer.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { createMigrationSchema } from './migrationSchema.js';

describe('Storage offer edits migration', () => {
  it('keeps previous claims and pending emails and protects historical billing terms on rollback', async () => {
    const { db, migrator, drop } = await createMigrationSchema();
    try {
      const before = '20261220120000-AddApiTokens';
      const after = '20261220190000-EditStorageOffers';
      const original = await migrator.migrateTo(before);
      expect(original.error).toBeUndefined();
      const user = await new UserRepository(db).create({ name: 'Owner', email: 'owner@example.org', sub: 'owner' });
      const discordUserId = '123456789012345678';
      const terms = {
        name: 'Supporters',
        roleIds: [],
        discordUserIds: [discordUserId],
        freeGigabytes: 100,
        requiresSubscription: false,
        keepMinimum: false,
        endsAt: null,
        emailTemplate: 'thank_you' as const,
      };
      const offer = await db
        .insertInto('storageOffers')
        .values({ ...terms, createdBy: 'staff' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const grant = await db
        .insertInto('billingEntitlements')
        .values({ userId: user.id, freeGigabytes: 100, reason: 'Offer', createdBy: 'staff' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('storageOfferClaims')
        .values({
          offerId: offer.id,
          userId: user.id,
          entitlementId: grant.id,
          discordUserId,
          claimedAt: new Date(),
          emailDueAt: new Date(),
        })
        .execute();
      const applied = await migrator.migrateTo(after);
      expect(applied.error).toBeUndefined();
      const claim = await db.selectFrom('storageOfferClaims').selectAll().executeTakeFirstOrThrow();
      expect(claim).toMatchObject({ emailTemplate: 'thank_you', entitlementId: grant.id });
      const revert = await migrator.migrateTo(before);
      expect(revert.error).toBeUndefined();
      // The current repository needs the latest schema to edit the legacy offer.
      const reapplied = await migrator.migrateToLatest();
      expect(reapplied.error).toBeUndefined();
      const offers = new StorageOfferRepository(db);
      await offers.update(offer.id, 'staff', {
        ...terms,
        freeGigabytes: 200,
        emailTemplate: 'generic',
        upgradeCount: 1,
        expectedRevision: 1,
        expectedClaimCount: 1,
      });
      const rollback = await migrator.migrateTo(before);
      expect(rollback.error).toMatchObject({ message: expect.stringContaining('Cannot discard storage offer edits') });
      const restored = await migrator.migrateToLatest();
      expect(restored.error).toBeUndefined();
      expect(await offers.emailRecipient(claim.id, new Date())).toMatchObject({
        emailTemplate: 'thank_you',
        id: grant.id,
        freeGigabytes: 200,
      });
    } finally {
      await drop();
    }
  });
});
