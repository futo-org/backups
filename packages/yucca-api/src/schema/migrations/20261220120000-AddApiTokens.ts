import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "apiTokens" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "name" character varying NOT NULL,
  "tokenHash" character varying NOT NULL,
  "prefix" character varying NOT NULL,
  "scopes" character varying[] NOT NULL,
  "expiresAt" timestamp with time zone,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "lastUsedAt" timestamp with time zone,
  "lastUsedIp" character varying,
  CONSTRAINT "apiTokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "apiTokens_tokenHash_uq" UNIQUE ("tokenHash"),
  CONSTRAINT "apiTokens_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "apiTokens_userId_idx" ON "apiTokens" ("userId");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "apiTokens";`.execute(db);
}
