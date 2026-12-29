ALTER TYPE "ticket_action_enum" ADD VALUE 'connection.delete';
--> statement-breakpoint
ALTER TABLE "tickets" ALTER COLUMN "repositoryId" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "tickets" ADD "connectionId" uuid;
--> statement-breakpoint
CREATE INDEX "tickets_connectionId_idx" ON "tickets" ("connectionId");
--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON UPDATE CASCADE ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_target_check" CHECK (("repositoryId" IS NULL) <> ("connectionId" IS NULL));
