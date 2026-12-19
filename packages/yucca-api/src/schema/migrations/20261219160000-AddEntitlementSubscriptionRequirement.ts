import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "billingEntitlements" ADD "requiresSubscription" boolean NOT NULL DEFAULT false,
    ADD "keepMinimum" boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT "billingEntitlements_minimum_check" CHECK (NOT "keepMinimum" OR "requiresSubscription");`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DO $$
  BEGIN
    LOCK TABLE "billingEntitlements" IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM "billingEntitlements" WHERE "requiresSubscription") THEN
      RAISE EXCEPTION 'Cannot remove subscription requirements while conditional storage grants exist';
    END IF;
    ALTER TABLE "billingEntitlements" DROP COLUMN "keepMinimum", DROP COLUMN "requiresSubscription";
  END $$;`.execute(db);
}
