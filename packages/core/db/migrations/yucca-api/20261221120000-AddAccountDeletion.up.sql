ALTER TYPE "audit_action_enum" ADD VALUE 'account.delete';
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "deletionRequestedAt" timestamp with time zone
