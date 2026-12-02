import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "connections" ADD "clientName" character varying;`.execute(db);
  await sql`UPDATE "connections" SET "clientName" = "name";`.execute(db);
  await sql`CREATE OR REPLACE FUNCTION connections_default_client_name()
  RETURNS TRIGGER
  LANGUAGE PLPGSQL
  AS $$
    BEGIN
      NEW."clientName" := COALESCE(NEW."clientName", NEW."name");
      RETURN NEW;
    END
  $$;`.execute(db);
  await sql`CREATE OR REPLACE TRIGGER "connections_default_client_name"
  BEFORE INSERT ON "connections"
  FOR EACH ROW
  EXECUTE FUNCTION connections_default_client_name();`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('function_connections_default_client_name', '{"type":"function","name":"connections_default_client_name","sql":"CREATE OR REPLACE FUNCTION connections_default_client_name()\\n  RETURNS TRIGGER\\n  LANGUAGE PLPGSQL\\n  AS $$\\n    BEGIN\\n      NEW.\\"clientName\\" := COALESCE(NEW.\\"clientName\\", NEW.\\"name\\");\\n      RETURN NEW;\\n    END\\n  $$;"}'::jsonb);`.execute(
    db,
  );
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('trigger_connections_default_client_name', '{"type":"trigger","name":"connections_default_client_name","sql":"CREATE OR REPLACE TRIGGER \\"connections_default_client_name\\"\\n  BEFORE INSERT ON \\"connections\\"\\n  FOR EACH ROW\\n  EXECUTE FUNCTION connections_default_client_name();"}'::jsonb);`.execute(
    db,
  );
  await sql`ALTER TABLE "connections" ALTER COLUMN "clientName" SET NOT NULL;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TRIGGER "connections_default_client_name" ON "connections";`.execute(db);
  await sql`DROP FUNCTION connections_default_client_name;`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'function_connections_default_client_name';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'trigger_connections_default_client_name';`.execute(db);
  await sql`ALTER TABLE "connections" DROP COLUMN "clientName";`.execute(db);
}
