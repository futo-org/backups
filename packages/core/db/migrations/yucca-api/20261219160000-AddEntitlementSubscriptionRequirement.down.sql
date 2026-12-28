DO $$
  BEGIN
    LOCK TABLE "billingEntitlements" IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM "billingEntitlements" WHERE "requiresSubscription") THEN
      RAISE EXCEPTION 'Cannot remove subscription requirements while conditional storage grants exist';
    END IF;
    ALTER TABLE "billingEntitlements" DROP COLUMN "keepMinimum", DROP COLUMN "requiresSubscription";
  END $$;
