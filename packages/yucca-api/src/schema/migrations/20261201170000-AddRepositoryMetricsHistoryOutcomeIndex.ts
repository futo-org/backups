import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE INDEX "repositoryMetricsHistory_repositoryId_outcome_idx" ON "repositoryMetricsHistory" ("repositoryId", "createdAt", "id") WHERE ("backupStatus" IN ('complete', 'warn', 'failed'));`.execute(
    db,
  );
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_repositoryMetricsHistory_repositoryId_outcome_idx', '{"type":"index","name":"repositoryMetricsHistory_repositoryId_outcome_idx","sql":"CREATE INDEX \\"repositoryMetricsHistory_repositoryId_outcome_idx\\" ON \\"repositoryMetricsHistory\\" (\\"repositoryId\\", \\"createdAt\\", \\"id\\") WHERE (\\"backupStatus\\" IN (''complete'', ''warn'', ''failed''));"}'::jsonb);`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX "repositoryMetricsHistory_repositoryId_outcome_idx";`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_repositoryMetricsHistory_repositoryId_outcome_idx';`.execute(
    db,
  );
}
