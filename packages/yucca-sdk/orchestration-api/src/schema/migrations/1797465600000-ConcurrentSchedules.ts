import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "futo_backups_schedule" ADD COLUMN "concurrent" boolean NOT NULL DEFAULT false;`.execute(db);
  await sql`ALTER TABLE "futo_backups_jobs" ADD COLUMN "batchId" uuid;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "futo_backups_jobs" DROP COLUMN "batchId";`.execute(db);
  await sql`ALTER TABLE "futo_backups_schedule" DROP COLUMN "concurrent";`.execute(db);
}
