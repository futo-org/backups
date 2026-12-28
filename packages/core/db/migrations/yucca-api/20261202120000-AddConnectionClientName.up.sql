ALTER TABLE "connections" ADD "clientName" character varying;
--> statement-breakpoint
UPDATE "connections" SET "clientName" = "name";
--> statement-breakpoint
CREATE OR REPLACE FUNCTION connections_default_client_name()
  RETURNS TRIGGER
  LANGUAGE PLPGSQL
  AS $$
    BEGIN
      NEW."clientName" := COALESCE(NEW."clientName", NEW."name");
      RETURN NEW;
    END
  $$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "connections_default_client_name"
  BEFORE INSERT ON "connections"
  FOR EACH ROW
  EXECUTE FUNCTION connections_default_client_name();
--> statement-breakpoint
INSERT INTO "migration_overrides" ("name", "value") VALUES ('function_connections_default_client_name', '{"type":"function","name":"connections_default_client_name","sql":"CREATE OR REPLACE FUNCTION connections_default_client_name()\n  RETURNS TRIGGER\n  LANGUAGE PLPGSQL\n  AS $$\n    BEGIN\n      NEW.\"clientName\" := COALESCE(NEW.\"clientName\", NEW.\"name\");\n      RETURN NEW;\n    END\n  $$;"}'::jsonb);
--> statement-breakpoint
INSERT INTO "migration_overrides" ("name", "value") VALUES ('trigger_connections_default_client_name', '{"type":"trigger","name":"connections_default_client_name","sql":"CREATE OR REPLACE TRIGGER \"connections_default_client_name\"\n  BEFORE INSERT ON \"connections\"\n  FOR EACH ROW\n  EXECUTE FUNCTION connections_default_client_name();"}'::jsonb);
--> statement-breakpoint
ALTER TABLE "connections" ALTER COLUMN "clientName" SET NOT NULL;
