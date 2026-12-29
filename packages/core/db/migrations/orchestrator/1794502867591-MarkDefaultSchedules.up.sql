UPDATE "futo_backups_schedule" SET "cron" = '@daily' WHERE "cron" = '0 3 * * *';
--> statement-breakpoint
UPDATE "futo_backups_schedule" SET "cron" = '@weekly' WHERE "cron" = '0 3 * * 0';
--> statement-breakpoint
UPDATE "futo_backups_schedule" SET "cron" = '@monthly' WHERE "cron" = '0 3 1 * *';
