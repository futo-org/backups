CREATE TABLE "connections" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "type" character varying NOT NULL,
  "name" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "lastSeenAt" timestamp with time zone,
  CONSTRAINT "connections_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "connections_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "connections_userId_idx" ON "connections" ("userId");
--> statement-breakpoint
ALTER TABLE "sessions" ADD "connectionId" uuid;
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON UPDATE CASCADE ON DELETE CASCADE;
--> statement-breakpoint
CREATE INDEX "sessions_connectionId_idx" ON "sessions" ("connectionId");
--> statement-breakpoint
ALTER TABLE "sessions" ADD "kind" character varying;
--> statement-breakpoint
ALTER TABLE "repositories" ADD "connectionId" uuid;
--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON UPDATE CASCADE ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "repositories_connectionId_idx" ON "repositories" ("connectionId");
--> statement-breakpoint
INSERT INTO "connections" ("userId", "type", "name")
  SELECT "id", 'immich', 'Immich' FROM "users" WHERE "sub" != 'yucca-admin-service';
--> statement-breakpoint
INSERT INTO "connections" ("userId", "type", "name")
  SELECT "id", 'restic', 'admin' FROM "users" WHERE "sub" = 'yucca-admin-service';
--> statement-breakpoint
UPDATE "repositories" r SET "connectionId" = c."id" FROM "connections" c WHERE c."userId" = r."userId";
--> statement-breakpoint
ALTER TABLE "repositories" ALTER COLUMN "connectionId" SET NOT NULL;
