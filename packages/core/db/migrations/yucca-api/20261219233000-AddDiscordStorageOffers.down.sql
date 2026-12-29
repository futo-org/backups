DO $$
  BEGIN
    LOCK TABLE "storageOffers" IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM "storageOffers") THEN
      RAISE EXCEPTION 'Cannot remove storage offers while offers exist';
    END IF;
  END $$;
--> statement-breakpoint
DROP TABLE "storageOfferClaims";
--> statement-breakpoint
DROP TABLE "storageOffers";
