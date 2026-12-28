ALTER TABLE "backupNotificationPreferences" ADD "onOverdue" boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE "backupNotificationPreferences" ADD "overdueGraceHours" integer NOT NULL DEFAULT 24;
--> statement-breakpoint
ALTER TABLE "connectionBackupNotificationPreferences" ADD "onOverdue" boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE "connectionBackupNotificationPreferences" ADD "overdueGraceHours" integer NOT NULL DEFAULT 24;
--> statement-breakpoint
ALTER TABLE "repositoryMetrics" ADD "lastSuccessfulBackup" timestamp with time zone;
--> statement-breakpoint
UPDATE "repositoryMetrics" SET "lastSuccessfulBackup" = "successes"."backup"
  FROM (
    SELECT "repositoryId", max("backup") AS "backup"
    FROM "repositoryMetricsHistory"
    WHERE "backupStatus" IN ('complete', 'warn')
    GROUP BY "repositoryId"
  ) AS "successes"
  WHERE "successes"."repositoryId" = "repositoryMetrics"."id";
--> statement-breakpoint
CREATE TABLE "repositorySchedules" (
  "repositoryId" uuid NOT NULL,
  "schedules" jsonb NOT NULL,
  "paused" boolean NOT NULL,
  "graceSeconds" integer NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  "overdueSince" timestamp with time zone,
  "overdueNotifiedAt" timestamp with time zone,
  CONSTRAINT "repositorySchedules_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "repositorySchedules_pkey" PRIMARY KEY ("repositoryId")
);
