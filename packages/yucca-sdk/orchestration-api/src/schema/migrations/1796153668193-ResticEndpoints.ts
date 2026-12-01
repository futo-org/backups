import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "futo_backups_restic_endpoints" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "secretHash" text NOT NULL,
  "remoteId" text NOT NULL,
  "appendOnly" boolean NOT NULL DEFAULT false,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "futo_backups_restic_endpoints_name_uq" UNIQUE ("name"),
  CONSTRAINT "futo_backups_restic_endpoints_pkey" PRIMARY KEY ("id")
);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "futo_backups_restic_endpoints";`.execute(db);
}
