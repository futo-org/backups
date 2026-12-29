DROP INDEX "repositoryMetricsHistory_repositoryId_outcome_idx";
--> statement-breakpoint
DELETE FROM "migration_overrides" WHERE "name" = 'index_repositoryMetricsHistory_repositoryId_outcome_idx';
