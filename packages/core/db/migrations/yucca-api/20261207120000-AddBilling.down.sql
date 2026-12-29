DELETE FROM "auditLog" WHERE "action" IN ('family.lift-wait', 'billing.admin');
--> statement-breakpoint
ALTER TYPE "audit_action_enum" RENAME TO "audit_action_enum_old";
--> statement-breakpoint
CREATE TYPE "audit_action_enum" AS ENUM ('repository.delete','repository.disable-worm');
--> statement-breakpoint
ALTER TABLE "auditLog" ALTER COLUMN "action" TYPE audit_action_enum USING "action"::text::audit_action_enum;
--> statement-breakpoint
DROP TYPE "audit_action_enum_old";
--> statement-breakpoint
DROP TABLE "billingProviderEvents";
--> statement-breakpoint
DROP TABLE "billingAccountMemberHistory";
--> statement-breakpoint
DROP TABLE "billingCheckouts";
--> statement-breakpoint
DROP TABLE "billingStatements";
--> statement-breakpoint
DROP TABLE "billingStatusChanges";
--> statement-breakpoint
DROP TABLE "billingUsageRecords";
--> statement-breakpoint
DROP TABLE "billingSubscriptions";
--> statement-breakpoint
DROP TABLE "billingTaxEvidence";
--> statement-breakpoint
DROP TABLE "billingCustomers";
--> statement-breakpoint
DELETE FROM "migration_overrides" WHERE "name" = 'index_billingSubscriptions_one_open_per_customer';
--> statement-breakpoint
DELETE FROM "repositoryMeterHistory" AS meter
    WHERE NOT EXISTS (SELECT FROM "repositories" AS repository WHERE repository.id = meter."repositoryId");
--> statement-breakpoint
DROP INDEX "repositoryMeterHistory_userId_timestamp_idx";
--> statement-breakpoint
ALTER TABLE "repositoryMeterHistory"
    ADD CONSTRAINT "repositoryMeterHistory_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
    DROP COLUMN "connectionType",
    DROP COLUMN "connectionId",
    DROP COLUMN "userId";
