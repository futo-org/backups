ALTER TABLE "repositoryMetrics" DROP COLUMN "lastSuccessfulBackup";
--> statement-breakpoint
ALTER TABLE "backupNotificationPreferences" DROP COLUMN "onOverdue";
--> statement-breakpoint
ALTER TABLE "backupNotificationPreferences" DROP COLUMN "overdueGraceHours";
--> statement-breakpoint
ALTER TABLE "connectionBackupNotificationPreferences" DROP COLUMN "onOverdue";
--> statement-breakpoint
ALTER TABLE "connectionBackupNotificationPreferences" DROP COLUMN "overdueGraceHours";
--> statement-breakpoint
DROP TABLE "repositorySchedules";
