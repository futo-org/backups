import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "futo_backups_api_keys" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "userId" text NOT NULL,
  "keyHash" text NOT NULL,
  "prefix" text NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "lastUsedAt" timestamp with time zone,
  CONSTRAINT "futo_backups_api_keys_keyHash_uq" UNIQUE ("keyHash"),
  CONSTRAINT "futo_backups_api_keys_pkey" PRIMARY KEY ("id")
);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "futo_backups_api_keys";`.execute(db);
}
