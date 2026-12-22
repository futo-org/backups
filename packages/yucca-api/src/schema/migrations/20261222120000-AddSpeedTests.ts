import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "speedTests" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "connectionId" uuid,
  "siteCode" character varying NOT NULL,
  "trigger" character varying NOT NULL,
  "connections" integer NOT NULL,
  "hostApp" character varying,
  "hostVersion" character varying,
  "sdkVersion" character varying,
  "os" character varying,
  "ipAddress" character varying,
  "direction" character varying NOT NULL,
  "state" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL,
  "queuedAt" timestamp with time zone NOT NULL,
  "lastSeenAt" timestamp with time zone NOT NULL,
  "startedAt" timestamp with time zone,
  "expiresAt" timestamp with time zone,
  "measuredAt" timestamp with time zone,
  CONSTRAINT "speedTests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "speedTests_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "speedTests_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "speedTests_siteCode_direction_state_idx" ON "speedTests" ("siteCode", "direction", "state");`.execute(
    db,
  );
  await sql`CREATE INDEX "speedTests_userId_idx" ON "speedTests" ("userId");`.execute(db);
  await sql`CREATE TABLE "speedTestResults" (
  "id" uuid NOT NULL,
  "userId" uuid NOT NULL,
  "connectionId" uuid,
  "siteCode" character varying NOT NULL,
  "trigger" character varying NOT NULL,
  "connections" integer NOT NULL,
  "hostApp" character varying,
  "hostVersion" character varying,
  "sdkVersion" character varying,
  "os" character varying,
  "ipAddress" character varying,
  "upload" jsonb NOT NULL,
  "download" jsonb,
  "createdAt" timestamp with time zone NOT NULL,
  CONSTRAINT "speedTestResults_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "speedTestResults_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "speedTestResults_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "speedTestResults_userId_idx" ON "speedTestResults" ("userId");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "speedTestResults";`.execute(db);
  await sql`DROP TABLE "speedTests";`.execute(db);
}
