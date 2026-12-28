ALTER TABLE "billingEntitlements" ADD "freeGigabytes" integer,
    ADD CONSTRAINT "billingEntitlements_quota_check" CHECK (
      "freeGigabytes" IS NULL OR ("userId" IS NOT NULL AND "freeGigabytes" BETWEEN 1 AND 9007199)
    );
