DO $$
    BEGIN
      LOCK TABLE "storageOffers" IN ACCESS EXCLUSIVE MODE;
      IF EXISTS (SELECT 1 FROM "storageOffers" WHERE "editHistory" IS NOT NULL) THEN
        RAISE EXCEPTION 'Cannot discard storage offer edits or historical billing allowances';
      END IF;
    END $$;
--> statement-breakpoint
DROP TABLE "storageOfferGrantHistory"
--> statement-breakpoint
ALTER TABLE "storageOfferClaims" DROP COLUMN "emailTemplate"
--> statement-breakpoint
ALTER TABLE "storageOffers" DROP COLUMN "editHistory"
