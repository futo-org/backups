import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "billingCustomers" ADD "confirmedIp" character varying;`.execute(db);
  await sql`ALTER TABLE "billingCustomers" ADD "confirmedIpAt" timestamp with time zone;`.execute(db);
  await sql`CREATE INDEX "billingCustomers_confirmedIpAt_idx" ON "billingCustomers" ("confirmedIpAt");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX "billingCustomers_confirmedIpAt_idx";`.execute(db);
  await sql`ALTER TABLE "billingCustomers" DROP COLUMN "confirmedIpAt";`.execute(db);
  await sql`ALTER TABLE "billingCustomers" DROP COLUMN "confirmedIp";`.execute(db);
}
