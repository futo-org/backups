CREATE TYPE "backup_status_enum" AS ENUM ('incomplete','complete','warn','failed');
--> statement-breakpoint
ALTER TABLE "repositoryMetrics" ADD "lastBackupStatus" backup_status_enum;
--> statement-breakpoint
ALTER TABLE "repositoryMetricsHistory" ADD "backupStatus" backup_status_enum;
--> statement-breakpoint

    UPDATE "repositoryMetrics"
    SET "lastBackupStatus" = CASE
      WHEN "lastStarted" IS NOT NULL AND ("lastBackup" IS NULL OR "lastStarted" > "lastBackup") THEN 'incomplete'::backup_status_enum
      WHEN "lastBackup" IS NULL THEN NULL
      WHEN "lastSuccessfulBackup" = "lastBackup" THEN 'complete'::backup_status_enum
      ELSE 'failed'::backup_status_enum
    END
  
--> statement-breakpoint

    UPDATE "repositoryMetricsHistory"
    SET "backupStatus" = CASE
      WHEN "started" IS NOT NULL AND ("backup" IS NULL OR "started" > "backup") THEN 'incomplete'::backup_status_enum
      WHEN "backup" IS NULL THEN NULL
      WHEN "successfulBackup" = "backup" THEN 'complete'::backup_status_enum
      ELSE 'failed'::backup_status_enum
    END
  
--> statement-breakpoint
ALTER TABLE "repositoryMetrics" DROP COLUMN "lastSuccessfulBackup";
--> statement-breakpoint
ALTER TABLE "repositoryMetricsHistory" DROP COLUMN "successfulBackup";
