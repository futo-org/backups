import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "discordTickets" ADD "freshdeskRefusedAt" timestamp with time zone;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "discordTickets" DROP COLUMN "freshdeskRefusedAt";`.execute(db);
}
