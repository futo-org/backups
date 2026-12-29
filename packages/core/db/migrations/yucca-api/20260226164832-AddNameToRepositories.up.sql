ALTER TABLE "repositories" ADD "name" text NOT NULL DEFAULT 'Unnamed Backup';
--> statement-breakpoint
ALTER TABLE "repositories" ALTER COLUMN "name" SET DEFAULT NULL;
