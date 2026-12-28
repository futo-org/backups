ALTER TABLE "users" DROP COLUMN "deletionRequestedAt"
--> statement-breakpoint
DELETE FROM "auditLog" WHERE "action" = 'account.delete';
--> statement-breakpoint
ALTER TYPE "audit_action_enum" RENAME TO "audit_action_enum_old";
--> statement-breakpoint
CREATE TYPE "audit_action_enum" AS ENUM ('repository.delete','repository.disable-worm','family.lift-wait','billing.admin');
--> statement-breakpoint
ALTER TABLE "auditLog" ALTER COLUMN "action" TYPE audit_action_enum USING "action"::text::audit_action_enum;
--> statement-breakpoint
DROP TYPE "audit_action_enum_old";
