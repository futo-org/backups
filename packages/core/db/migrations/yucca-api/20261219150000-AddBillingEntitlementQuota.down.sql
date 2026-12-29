DO $$
  BEGIN
    LOCK TABLE "billingEntitlements" IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM "billingEntitlements" WHERE "freeGigabytes" IS NOT NULL) THEN
      RAISE EXCEPTION 'Cannot remove quota support while limited storage grants exist';
    END IF;
    ALTER TABLE "billingEntitlements" DROP COLUMN "freeGigabytes";
  END $$;
