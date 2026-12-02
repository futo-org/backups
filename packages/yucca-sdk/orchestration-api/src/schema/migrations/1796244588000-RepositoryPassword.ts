import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "futo_backups_repositories" ADD COLUMN "password" text;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "futo_backups_repositories" DROP COLUMN "password";`.execute(db);
}
