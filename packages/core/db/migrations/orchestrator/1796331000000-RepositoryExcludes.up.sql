ALTER TABLE "futo_backups_repositories" ADD COLUMN "excludePaths" text[] NOT NULL DEFAULT '{}'::text[];
--> statement-breakpoint
ALTER TABLE "futo_backups_repositories" ADD COLUMN "excludePatterns" text[] NOT NULL DEFAULT '{}'::text[];
