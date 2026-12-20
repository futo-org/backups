import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "importJobs" ADD "progressAt" timestamp with time zone NOT NULL DEFAULT now();`.execute(db);
  await sql`CREATE TABLE "importActions" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid,
  "jobId" uuid,
  "action" character varying NOT NULL,
  "limitTB" integer,
  "staffSub" character varying NOT NULL,
  "reason" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "importActions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "importActions_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "importActions_action_createdAt_idx" ON "importActions" ("action", "createdAt");`.execute(db);
  await sql`CREATE INDEX "importActions_userId_createdAt_idx" ON "importActions" ("userId", "createdAt");`.execute(db);
  await sql`CREATE INDEX "importActions_userId_idx" ON "importActions" ("userId");`.execute(db);
  await sql`CREATE TABLE "importHeartbeats" (
  "node" character varying NOT NULL,
  "cluster" character varying NOT NULL,
  "drained" boolean NOT NULL,
  "seenAt" timestamp with time zone NOT NULL,
  CONSTRAINT "importHeartbeats_pkey" PRIMARY KEY ("node")
);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "importJobs" DROP COLUMN "progressAt";`.execute(db);
  await sql`DROP TABLE "importActions";`.execute(db);
  await sql`DROP TABLE "importHeartbeats";`.execute(db);
}
