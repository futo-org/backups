import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "storageOffers" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "name" character varying NOT NULL,
  "roleIds" character varying[] NOT NULL,
  "discordUserIds" character varying[] NOT NULL,
  "freeGigabytes" integer NOT NULL,
  "requiresSubscription" boolean NOT NULL,
  "keepMinimum" boolean NOT NULL,
  "endsAt" timestamp with time zone,
  "emailTemplate" character varying,
  "createdBy" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "closedAt" timestamp with time zone,
  "closedBy" character varying,
  CONSTRAINT "storageOffers_audience_check" CHECK (cardinality("roleIds") + cardinality("discordUserIds") > 0),
  CONSTRAINT "storageOffers_minimum_check" CHECK (NOT "keepMinimum" OR "requiresSubscription"),
  CONSTRAINT "storageOffers_quota_check" CHECK ("freeGigabytes" BETWEEN 1 AND 9007199),
  CONSTRAINT "storageOffers_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE TABLE "storageOfferClaims" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "entitlementId" uuid,
  "offerId" uuid NOT NULL,
  "userId" uuid,
  "discordUserId" character varying NOT NULL,
  "claimedAt" timestamp with time zone NOT NULL,
  "emailDueAt" timestamp with time zone,
  "emailAttempts" integer NOT NULL DEFAULT 0,
  CONSTRAINT "storageOfferClaims_entitlementId_fkey" FOREIGN KEY ("entitlementId") REFERENCES "billingEntitlements" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "storageOfferClaims_entitlementId_uq" UNIQUE ("entitlementId"),
  CONSTRAINT "storageOfferClaims_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "storageOffers" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "storageOfferClaims_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "storageOfferClaims_offerId_userId_uq" UNIQUE ("offerId", "userId"),
  CONSTRAINT "storageOfferClaims_offerId_discordUserId_uq" UNIQUE ("offerId", "discordUserId"),
  CONSTRAINT "storageOfferClaims_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "storageOfferClaims_emailDueAt_idx" ON "storageOfferClaims" ("emailDueAt");`.execute(db);
  await sql`CREATE INDEX "storageOfferClaims_userId_idx" ON "storageOfferClaims" ("userId");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DO $$
  BEGIN
    LOCK TABLE "storageOffers" IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM "storageOffers") THEN
      RAISE EXCEPTION 'Cannot remove storage offers while offers exist';
    END IF;
  END $$;`.execute(db);
  await sql`DROP TABLE "storageOfferClaims";`.execute(db);
  await sql`DROP TABLE "storageOffers";`.execute(db);
}
