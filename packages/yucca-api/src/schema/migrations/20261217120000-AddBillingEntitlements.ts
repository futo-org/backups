import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "billingUsageRecords" ADD "entitled" boolean NOT NULL DEFAULT false;`.execute(db);
  await sql`CREATE TABLE "billingEntitlements" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid,
  "domain" character varying,
  "endsAt" timestamp with time zone,
  "revokedAt" timestamp with time zone,
  "revokedBy" character varying,
  "reason" character varying NOT NULL,
  "createdBy" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingEntitlements_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "billingEntitlements_target_check" CHECK (("userId" IS NULL) <> ("domain" IS NULL)),
  CONSTRAINT "billingEntitlements_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingEntitlements_userId_idx" ON "billingEntitlements" ("userId");`.execute(db);
  await sql`CREATE INDEX "billingEntitlements_domain_idx" ON "billingEntitlements" ("domain");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "billingUsageRecords" DROP COLUMN "entitled";`.execute(db);
  await sql`DROP TABLE "billingEntitlements";`.execute(db);
}
