import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "testingGroups" ADD "discordTesterRole" boolean NOT NULL DEFAULT false;`.execute(db);
  await sql`ALTER TABLE "discordLinks" ADD "testerRoleGrantedAt" timestamp with time zone;`.execute(db);
  await sql`ALTER TABLE "discordLinks" ADD "testerWelcomedAt" timestamp with time zone;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "discordLinks" DROP COLUMN "testerWelcomedAt";`.execute(db);
  await sql`ALTER TABLE "discordLinks" DROP COLUMN "testerRoleGrantedAt";`.execute(db);
  await sql`ALTER TABLE "testingGroups" DROP COLUMN "discordTesterRole";`.execute(db);
}
