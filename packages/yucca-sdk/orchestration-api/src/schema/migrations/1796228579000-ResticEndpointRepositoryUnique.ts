import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "futo_backups_restic_endpoints" ADD CONSTRAINT "futo_backups_restic_endpoints_remoteId_uq" UNIQUE ("remoteId");`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "futo_backups_restic_endpoints" DROP CONSTRAINT "futo_backups_restic_endpoints_remoteId_uq";`.execute(
    db,
  );
}
