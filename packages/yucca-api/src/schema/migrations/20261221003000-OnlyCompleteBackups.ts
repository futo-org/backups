import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`UPDATE "repositoryMetrics" AS m SET "lastSuccessfulBackup" = greatest(
    CASE WHEN m."lastBackupStatus" = 'complete' THEN m."lastBackup" END,
    (SELECT max(h."backup") FROM "repositoryMetricsHistory" h
      WHERE h."repositoryId" = m."id" AND h."backupStatus" = 'complete')
  ) WHERE m."lastSuccessfulBackup" IS NOT NULL OR m."lastBackupStatus" = 'complete'`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`UPDATE "repositoryMetrics" AS m SET "lastSuccessfulBackup" = greatest(m."lastSuccessfulBackup",
    (SELECT max(h."backup") FROM "repositoryMetricsHistory" h
      WHERE h."repositoryId" = m."id" AND h."backupStatus" = 'warn')
  )`.execute(db);
}
