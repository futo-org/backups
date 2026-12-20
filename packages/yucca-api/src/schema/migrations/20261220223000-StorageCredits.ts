import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "billingUsageRecords" ADD COLUMN "creditFunded" bigint, ADD COLUMN "creditRequired" bigint`.execute(
    db,
  );
  await sql`CREATE TABLE "storageCredits" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId" uuid NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    source varchar NOT NULL,
    reference varchar NOT NULL,
    "megabyteMonths" bigint NOT NULL,
    reason varchar NOT NULL,
    "createdBy" varchar NOT NULL,
    "createdAt" timestamptz NOT NULL,
    "endsAt" timestamptz,
    "revokedAt" timestamptz,
    "revokedBy" varchar,
    CONSTRAINT "storageCredits_source_reference_uq" UNIQUE (source, reference),
    CONSTRAINT "storageCredits_amount_check" CHECK ("megabyteMonths" > 0)
  )`.execute(db);
  await sql`CREATE INDEX "storageCredits_userId_idx" ON "storageCredits" ("userId")`.execute(db);
  await sql`CREATE TABLE "storageCreditDays" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId" uuid NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    "usageRecordId" uuid UNIQUE REFERENCES "billingUsageRecords"(id) ON UPDATE CASCADE ON DELETE CASCADE,
    day timestamptz NOT NULL,
    "userIds" uuid[] NOT NULL,
    "periodStart" timestamptz NOT NULL,
    "periodEnd" timestamptz NOT NULL,
    "anchorDay" integer NOT NULL,
    "byteDays" bigint NOT NULL,
    required bigint NOT NULL,
    funded bigint NOT NULL,
    CONSTRAINT "storageCreditDays_userId_day_uq" UNIQUE ("userId", day)
  )`.execute(db);
  await sql`CREATE TABLE "storageCreditDebits" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "creditId" uuid NOT NULL REFERENCES "storageCredits"(id) ON UPDATE CASCADE ON DELETE CASCADE,
    "dayId" uuid NOT NULL REFERENCES "storageCreditDays"(id) ON UPDATE CASCADE ON DELETE CASCADE,
    "megabyteMonths" bigint NOT NULL,
    CONSTRAINT "storageCreditDebits_creditId_dayId_uq" UNIQUE ("creditId", "dayId"),
    CONSTRAINT "storageCreditDebits_amount_check" CHECK ("megabyteMonths" > 0)
  )`.execute(db);
  await sql`CREATE INDEX "storageCreditDebits_dayId_idx" ON "storageCreditDebits" ("dayId")`.execute(db);
  await sql`ALTER TABLE "storageOffers" ADD COLUMN "isCredit" boolean NOT NULL DEFAULT false,
    ADD COLUMN "creditExpiresAt" timestamptz,
    ADD CONSTRAINT "storageOffers_credit_check" CHECK (
      ("isCredit" AND NOT "requiresSubscription" AND NOT "keepMinimum") OR
      (NOT "isCredit" AND "creditExpiresAt" IS NULL)
    )`.execute(db);
  await sql`ALTER TABLE "storageOfferClaims" ADD COLUMN "creditId" uuid UNIQUE
    REFERENCES "storageCredits"(id) ON UPDATE CASCADE ON DELETE SET NULL,
    ADD CONSTRAINT "storageOfferClaims_reward_check" CHECK ("creditId" IS NULL OR "entitlementId" IS NULL)`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DO $$ BEGIN
    IF EXISTS (SELECT FROM "billingUsageRecords" WHERE "creditFunded" IS NOT NULL)
       OR EXISTS (SELECT FROM "storageCredits") OR EXISTS (SELECT FROM "storageOffers" WHERE "isCredit") THEN
      RAISE EXCEPTION 'Cannot remove storage credits while credits or credit offers exist';
    END IF;
  END $$`.execute(db);
  await sql`ALTER TABLE "billingUsageRecords" DROP COLUMN "creditFunded", DROP COLUMN "creditRequired"`.execute(db);
  await sql`ALTER TABLE "storageOfferClaims" DROP COLUMN "creditId"`.execute(db);
  await sql`ALTER TABLE "storageOffers" DROP COLUMN "isCredit", DROP COLUMN "creditExpiresAt"`.execute(db);
  await sql`DROP TABLE "storageCreditDebits", "storageCreditDays", "storageCredits"`.execute(db);
}
