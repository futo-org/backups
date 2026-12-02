import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "connections" ADD "clientName" character varying;`.execute(db);
  await sql`UPDATE "connections" SET "clientName" = "name";`.execute(db);
  await sql`ALTER TABLE "connections" ALTER COLUMN "clientName" SET NOT NULL;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "connections" DROP COLUMN "clientName";`.execute(db);
}
