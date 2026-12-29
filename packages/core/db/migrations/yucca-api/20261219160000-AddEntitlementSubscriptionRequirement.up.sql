ALTER TABLE "billingEntitlements" ADD "requiresSubscription" boolean NOT NULL DEFAULT false,
    ADD "keepMinimum" boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT "billingEntitlements_minimum_check" CHECK (NOT "keepMinimum" OR "requiresSubscription");
