ALTER TABLE "repositoryMetrics" ADD "lastSuccessfulBackup" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "repositoryMetricsHistory" ADD "successfulBackup" timestamp with time zone;
--> statement-breakpoint

    UPDATE "repositoryMetrics"
    SET "lastSuccessfulBackup" = "lastBackup"
    WHERE "lastBackupStatus" IN ('complete', 'warn')
  
--> statement-breakpoint

    UPDATE "repositoryMetricsHistory"
    SET "successfulBackup" = "backup"
    WHERE "backupStatus" IN ('complete', 'warn')
  
--> statement-breakpoint
ALTER TABLE "repositoryMetrics" DROP COLUMN "lastBackupStatus";
--> statement-breakpoint
ALTER TABLE "repositoryMetricsHistory" DROP COLUMN "backupStatus";
--> statement-breakpoint
DROP TYPE "backup_status_enum";
