UPDATE "futo_backups_schedule" SET "cron" = '0 3 * * *' WHERE "cron" = '@daily';
--> statement-breakpoint
UPDATE "futo_backups_schedule" SET "cron" = '0 3 * * 0' WHERE "cron" = '@weekly';
--> statement-breakpoint
UPDATE "futo_backups_schedule" SET "cron" = '0 3 1 * *' WHERE "cron" = '@monthly';
