CREATE TYPE "audit_action_enum" AS ENUM ('repository.delete','repository.disable-worm');
--> statement-breakpoint
CREATE TABLE "auditLog" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "action" audit_action_enum NOT NULL,
  "userId" uuid,
  "detail" jsonb NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "auditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "auditLog_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "auditLog_userId_idx" ON "auditLog" ("userId");
