CREATE TYPE "ticket_action_enum" AS ENUM ('repository.delete','repository.disable-worm');
--> statement-breakpoint
CREATE TABLE "tickets" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "token" character varying NOT NULL,
  "oidcState" character varying NOT NULL,
  "oidcCodeVerifier" character varying NOT NULL,
  "userId" uuid NOT NULL,
  "repositoryId" uuid NOT NULL,
  "action" ticket_action_enum NOT NULL,
  "validAt" timestamp with time zone,
  "expiresAt" timestamp with time zone NOT NULL,
  "consumedAt" timestamp with time zone,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "tickets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "tickets_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "tickets_token_uq" UNIQUE ("token"),
  CONSTRAINT "tickets_oidcState_uq" UNIQUE ("oidcState"),
  CONSTRAINT "tickets_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "tickets_userId_idx" ON "tickets" ("userId");
--> statement-breakpoint
CREATE INDEX "tickets_repositoryId_idx" ON "tickets" ("repositoryId");
