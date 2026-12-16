import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "backupNotificationPreferences" ADD "onOverdue" boolean NOT NULL DEFAULT true;`.execute(db);
  await sql`ALTER TABLE "backupNotificationPreferences" ADD "overdueGraceHours" integer NOT NULL DEFAULT 24;`.execute(
    db,
  );
  await sql`ALTER TABLE "connectionBackupNotificationPreferences" ADD "onOverdue" boolean NOT NULL DEFAULT true;`.execute(
    db,
  );
  await sql`ALTER TABLE "connectionBackupNotificationPreferences" ADD "overdueGraceHours" integer NOT NULL DEFAULT 24;`.execute(
    db,
  );
  await sql`ALTER TABLE "repositoryMetrics" ADD "lastSuccessfulBackup" timestamp with time zone;`.execute(db);
  await sql`UPDATE "repositoryMetrics" SET "lastSuccessfulBackup" = "successes"."backup"
  FROM (
    SELECT "repositoryId", max("backup") AS "backup"
    FROM "repositoryMetricsHistory"
    WHERE "backupStatus" IN ('complete', 'warn')
    GROUP BY "repositoryId"
  ) AS "successes"
  WHERE "successes"."repositoryId" = "repositoryMetrics"."id";`.execute(db);
  await sql`CREATE TABLE "repositorySchedules" (
  "repositoryId" uuid NOT NULL,
  "schedules" jsonb NOT NULL,
  "paused" boolean NOT NULL,
  "graceSeconds" integer NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  "overdueSince" timestamp with time zone,
  "overdueNotifiedAt" timestamp with time zone,
  CONSTRAINT "repositorySchedules_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "repositorySchedules_pkey" PRIMARY KEY ("repositoryId")
);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "repositoryMetrics" DROP COLUMN "lastSuccessfulBackup";`.execute(db);
  await sql`ALTER TABLE "backupNotificationPreferences" DROP COLUMN "onOverdue";`.execute(db);
  await sql`ALTER TABLE "backupNotificationPreferences" DROP COLUMN "overdueGraceHours";`.execute(db);
  await sql`ALTER TABLE "connectionBackupNotificationPreferences" DROP COLUMN "onOverdue";`.execute(db);
  await sql`ALTER TABLE "connectionBackupNotificationPreferences" DROP COLUMN "overdueGraceHours";`.execute(db);
  await sql`DROP TABLE "repositorySchedules";`.execute(db);
}
