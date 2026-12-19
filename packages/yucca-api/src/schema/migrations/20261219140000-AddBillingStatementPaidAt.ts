import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "billingStatements" ADD "paidAt" timestamp with time zone;`.execute(db);
  await sql`ALTER TABLE "billingStatements" ADD "paidAtCheckedAt" timestamp with time zone;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "billingStatements" DROP COLUMN "paidAtCheckedAt";`.execute(db);
  await sql`ALTER TABLE "billingStatements" DROP COLUMN "paidAt";`.execute(db);
}
