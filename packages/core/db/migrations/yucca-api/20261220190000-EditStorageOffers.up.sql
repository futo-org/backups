ALTER TABLE "storageOffers" ADD COLUMN "editHistory" jsonb
--> statement-breakpoint
ALTER TABLE "storageOfferClaims" ADD COLUMN "emailTemplate" character varying
--> statement-breakpoint
CREATE TABLE "storageOfferGrantHistory" (
    "entitlementId" uuid NOT NULL,
    "claimId" uuid NOT NULL,
    "revision" integer NOT NULL,
    CONSTRAINT "storageOfferGrantHistory_pkey" PRIMARY KEY ("entitlementId"),
    CONSTRAINT "storageOfferGrantHistory_entitlementId_fkey" FOREIGN KEY ("entitlementId")
      REFERENCES "billingEntitlements" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
    CONSTRAINT "storageOfferGrantHistory_claimId_fkey" FOREIGN KEY ("claimId")
      REFERENCES "storageOfferClaims" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
    CONSTRAINT "storageOfferGrantHistory_claimId_revision_uq" UNIQUE ("claimId","revision")
  )
--> statement-breakpoint
UPDATE "storageOfferClaims" c SET "emailTemplate" = o."emailTemplate"
    FROM "storageOffers" o WHERE c."offerId" = o.id AND c."emailDueAt" IS NOT NULL
