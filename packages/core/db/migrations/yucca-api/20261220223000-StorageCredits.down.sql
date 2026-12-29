DO $$ BEGIN
    IF EXISTS (SELECT FROM "billingUsageRecords" WHERE "creditFunded" IS NOT NULL)
       OR EXISTS (SELECT FROM "storageCredits") OR EXISTS (SELECT FROM "storageOffers" WHERE "isCredit") THEN
      RAISE EXCEPTION 'Cannot remove storage credits while credits or credit offers exist';
    END IF;
  END $$
--> statement-breakpoint
ALTER TABLE "billingUsageRecords" DROP COLUMN "creditFunded"
--> statement-breakpoint
ALTER TABLE "storageOfferClaims" DROP COLUMN "creditId"
--> statement-breakpoint
ALTER TABLE "storageOffers" DROP COLUMN "isCredit", DROP COLUMN "creditExpiresAt"
--> statement-breakpoint
DROP TABLE "storageCreditDebits", "storageCreditDays", "storageCredits"
