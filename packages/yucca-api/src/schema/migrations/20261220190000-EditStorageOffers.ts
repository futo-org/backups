import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "storageOffers" ADD COLUMN "editHistory" jsonb`.execute(db);
  await sql`ALTER TABLE "storageOfferClaims" ADD COLUMN "emailTemplate" character varying`.execute(db);
  await sql`CREATE TABLE "storageOfferGrantHistory" (
    "entitlementId" uuid NOT NULL,
    "claimId" uuid NOT NULL,
    "revision" integer NOT NULL,
    CONSTRAINT "storageOfferGrantHistory_pkey" PRIMARY KEY ("entitlementId"),
    CONSTRAINT "storageOfferGrantHistory_entitlementId_fkey" FOREIGN KEY ("entitlementId")
      REFERENCES "billingEntitlements" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
    CONSTRAINT "storageOfferGrantHistory_claimId_fkey" FOREIGN KEY ("claimId")
      REFERENCES "storageOfferClaims" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
    CONSTRAINT "storageOfferGrantHistory_claimId_revision_uq" UNIQUE ("claimId","revision")
  )`.execute(db);
  await sql`UPDATE "storageOfferClaims" c SET "emailTemplate" = o."emailTemplate"
    FROM "storageOffers" o WHERE c."offerId" = o.id AND c."emailDueAt" IS NOT NULL`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DO $$
    BEGIN
      LOCK TABLE "storageOffers" IN ACCESS EXCLUSIVE MODE;
      IF EXISTS (SELECT 1 FROM "storageOffers" WHERE "editHistory" IS NOT NULL) THEN
        RAISE EXCEPTION 'Cannot discard storage offer edits or historical billing allowances';
      END IF;
    END $$;`.execute(db);
  await sql`DROP TABLE "storageOfferGrantHistory"`.execute(db);
  await sql`ALTER TABLE "storageOfferClaims" DROP COLUMN "emailTemplate"`.execute(db);
  await sql`ALTER TABLE "storageOffers" DROP COLUMN "editHistory"`.execute(db);
}
