import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TYPE "ticket_action_enum" ADD VALUE 'connection.delete';`.execute(db);
  await sql`ALTER TABLE "tickets" ALTER COLUMN "repositoryId" DROP NOT NULL;`.execute(db);
  await sql`ALTER TABLE "tickets" ADD "connectionId" uuid;`.execute(db);
  await sql`CREATE INDEX "tickets_connectionId_idx" ON "tickets" ("connectionId");`.execute(db);
  await sql`ALTER TABLE "tickets" ADD CONSTRAINT "tickets_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON UPDATE CASCADE ON DELETE CASCADE;`.execute(
    db,
  );
  await sql`ALTER TABLE "tickets" ADD CONSTRAINT "tickets_target_check" CHECK (("repositoryId" IS NULL) <> ("connectionId" IS NULL));`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DELETE FROM "tickets" WHERE "connectionId" IS NOT NULL;`.execute(db);
  await sql`ALTER TABLE "tickets" DROP CONSTRAINT "tickets_target_check";`.execute(db);
  await sql`ALTER TABLE "tickets" DROP CONSTRAINT "tickets_connectionId_fkey";`.execute(db);
  await sql`DROP INDEX "tickets_connectionId_idx";`.execute(db);
  await sql`ALTER TABLE "tickets" DROP COLUMN "connectionId";`.execute(db);
  await sql`ALTER TABLE "tickets" ALTER COLUMN "repositoryId" SET NOT NULL;`.execute(db);
  await sql`ALTER TYPE "ticket_action_enum" RENAME TO "ticket_action_enum_old";`.execute(db);
  await sql`CREATE TYPE "ticket_action_enum" AS ENUM ('repository.delete','repository.disable-worm');`.execute(db);
  await sql`ALTER TABLE "tickets" ALTER COLUMN "action" TYPE ticket_action_enum USING "action"::text::ticket_action_enum;`.execute(
    db,
  );
  await sql`DROP TYPE "ticket_action_enum_old";`.execute(db);
}
