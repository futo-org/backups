UPDATE "repositoryMetrics" SET "lastBackupStatus" = 'failed' WHERE "lastBackupStatus" = 'cancelled';
--> statement-breakpoint
UPDATE "repositoryMetricsHistory" SET "backupStatus" = 'failed' WHERE "backupStatus" = 'cancelled';
--> statement-breakpoint
ALTER TYPE "backup_status_enum" RENAME TO "backup_status_enum_old";
--> statement-breakpoint
CREATE TYPE "backup_status_enum" AS ENUM ('incomplete','complete','warn','failed');
--> statement-breakpoint
ALTER TABLE "repositoryMetrics" ALTER COLUMN "lastBackupStatus" TYPE backup_status_enum USING "lastBackupStatus"::text::backup_status_enum;
--> statement-breakpoint
ALTER TABLE "repositoryMetricsHistory" ALTER COLUMN "backupStatus" TYPE backup_status_enum USING "backupStatus"::text::backup_status_enum;
--> statement-breakpoint
DROP TYPE "backup_status_enum_old";
