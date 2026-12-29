DELETE FROM "tickets" WHERE "connectionId" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_target_check";
--> statement-breakpoint
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_connectionId_fkey";
--> statement-breakpoint
DROP INDEX "tickets_connectionId_idx";
--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "connectionId";
--> statement-breakpoint
ALTER TABLE "tickets" ALTER COLUMN "repositoryId" SET NOT NULL;
--> statement-breakpoint
ALTER TYPE "ticket_action_enum" RENAME TO "ticket_action_enum_old";
--> statement-breakpoint
CREATE TYPE "ticket_action_enum" AS ENUM ('repository.delete','repository.disable-worm');
--> statement-breakpoint
ALTER TABLE "tickets" ALTER COLUMN "action" TYPE ticket_action_enum USING "action"::text::ticket_action_enum;
--> statement-breakpoint
DROP TYPE "ticket_action_enum_old";
