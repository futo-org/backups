import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "futo_backups_repositories" ADD COLUMN "excludePaths" text[] NOT NULL DEFAULT '{}'::text[];`.execute(
    db,
  );
  await sql`ALTER TABLE "futo_backups_repositories" ADD COLUMN "excludePatterns" text[] NOT NULL DEFAULT '{}'::text[];`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "futo_backups_repositories" DROP COLUMN "excludePatterns";`.execute(db);
  await sql`ALTER TABLE "futo_backups_repositories" DROP COLUMN "excludePaths";`.execute(db);
}
