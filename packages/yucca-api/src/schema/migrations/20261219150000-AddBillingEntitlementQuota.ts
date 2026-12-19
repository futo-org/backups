import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "billingEntitlements" ADD "freeGigabytes" integer,
    ADD CONSTRAINT "billingEntitlements_quota_check" CHECK (
      "freeGigabytes" IS NULL OR ("userId" IS NOT NULL AND "freeGigabytes" BETWEEN 1 AND 9007199)
    );`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DO $$
  BEGIN
    LOCK TABLE "billingEntitlements" IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM "billingEntitlements" WHERE "freeGigabytes" IS NOT NULL) THEN
      RAISE EXCEPTION 'Cannot remove quota support while limited storage grants exist';
    END IF;
    ALTER TABLE "billingEntitlements" DROP COLUMN "freeGigabytes";
  END $$;`.execute(db);
}
