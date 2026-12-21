import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "webhookEndpoints" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "url" character varying NOT NULL,
  "description" character varying NOT NULL DEFAULT '',
  "eventTypes" character varying[] NOT NULL,
  "secret" character varying NOT NULL,
  "previousSecret" character varying,
  "previousSecretExpiresAt" timestamp with time zone,
  "disabledAt" timestamp with time zone,
  "disabledReason" character varying,
  "failingSince" timestamp with time zone,
  "lastFailedAt" timestamp with time zone,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "webhookEndpoints_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "webhookEndpoints_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "webhookEndpoints_userId_idx" ON "webhookEndpoints" ("userId");`.execute(db);
  await sql`CREATE TABLE "webhookDeliveries" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "endpointId" uuid NOT NULL,
  "messageId" character varying NOT NULL,
  "eventType" character varying NOT NULL,
  "payload" jsonb NOT NULL,
  "status" character varying NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "nextAttemptAt" timestamp with time zone,
  "lastAttemptAt" timestamp with time zone,
  "responseStatus" integer,
  "responseBody" character varying,
  "error" character varying,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "webhookDeliveries_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "webhookEndpoints" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "webhookDeliveries_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "webhookDeliveries_endpointId_idx" ON "webhookDeliveries" ("endpointId");`.execute(db);
  await sql`CREATE INDEX "webhookDeliveries_due_idx" ON "webhookDeliveries" ("nextAttemptAt") WHERE ("status" = 'pending');`.execute(
    db,
  );
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_webhookDeliveries_due_idx', '{"type":"index","name":"webhookDeliveries_due_idx","sql":"CREATE INDEX \\"webhookDeliveries_due_idx\\" ON \\"webhookDeliveries\\" (\\"nextAttemptAt\\") WHERE (\\"status\\" = ''pending'');"}'::jsonb);`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_webhookDeliveries_due_idx';`.execute(db);
  await sql`DROP TABLE "webhookDeliveries";`.execute(db);
  await sql`DROP TABLE "webhookEndpoints";`.execute(db);
}
