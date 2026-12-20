import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "importScans" (
  "id" uuid NOT NULL,
  "userId" uuid NOT NULL,
  "provider" character varying NOT NULL,
  "region" character varying NOT NULL,
  "bucket" character varying NOT NULL,
  "prefix" text NOT NULL,
  "sealed" text,
  "state" character varying NOT NULL,
  "reason" character varying,
  "results" jsonb NOT NULL,
  "quote" jsonb,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "expiresAt" timestamp with time zone NOT NULL,
  CONSTRAINT "importScans_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "importScans_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "importScans_userId_idx" ON "importScans" ("userId");`.execute(db);
  await sql`CREATE TABLE "importChunks" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "scanId" uuid NOT NULL,
  "candidateId" uuid NOT NULL,
  "part" integer NOT NULL,
  "manifest" jsonb NOT NULL,
  CONSTRAINT "importChunks_scanId_fkey" FOREIGN KEY ("scanId") REFERENCES "importScans" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "importChunks_candidateId_part_uq" UNIQUE ("candidateId", "part"),
  CONSTRAINT "importChunks_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "importChunks_scanId_idx" ON "importChunks" ("scanId");`.execute(db);
  await sql`CREATE TABLE "importJobs" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "scanId" uuid NOT NULL,
  "candidateId" uuid NOT NULL,
  "name" character varying NOT NULL,
  "state" character varying NOT NULL,
  "reason" character varying,
  "cursor" integer NOT NULL DEFAULT 0,
  "transferred" bigint NOT NULL DEFAULT 0,
  "attempts" integer NOT NULL DEFAULT 0,
  "provisioned" boolean NOT NULL DEFAULT false,
  "node" character varying,
  "lease" uuid,
  "leaseUntil" timestamp with time zone,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  "notifiedAt" timestamp with time zone,
  CONSTRAINT "importJobs_scanId_fkey" FOREIGN KEY ("scanId") REFERENCES "importScans" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "importJobs_scanId_candidateId_uq" UNIQUE ("scanId", "candidateId"),
  CONSTRAINT "importJobs_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "importJobs_state_updatedAt_idx" ON "importJobs" ("state", "updatedAt");`.execute(db);
  await sql`CREATE INDEX "importJobs_scanId_idx" ON "importJobs" ("scanId");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "importChunks";`.execute(db);
  await sql`DROP TABLE "importJobs";`.execute(db);
  await sql`DROP TABLE "importScans";`.execute(db);
}
