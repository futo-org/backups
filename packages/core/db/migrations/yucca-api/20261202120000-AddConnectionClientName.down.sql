DROP TRIGGER "connections_default_client_name" ON "connections";
--> statement-breakpoint
DROP FUNCTION connections_default_client_name;
--> statement-breakpoint
DELETE FROM "migration_overrides" WHERE "name" = 'function_connections_default_client_name';
--> statement-breakpoint
DELETE FROM "migration_overrides" WHERE "name" = 'trigger_connections_default_client_name';
--> statement-breakpoint
ALTER TABLE "connections" DROP COLUMN "clientName";
