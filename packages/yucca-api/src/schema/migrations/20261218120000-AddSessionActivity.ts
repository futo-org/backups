import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  // Default set separately so existing sessions keep NULL instead of claiming they started now.
  await sql`ALTER TABLE "sessions" ADD "createdAt" timestamp with time zone;`.execute(db);
  await sql`ALTER TABLE "sessions" ALTER COLUMN "createdAt" SET DEFAULT now();`.execute(db);
  await sql`ALTER TABLE "sessions" ADD "lastSeenAt" timestamp with time zone;`.execute(db);
  await sql`ALTER TABLE "sessions" ADD "lastSeenIp" character varying;`.execute(db);
  await sql`ALTER TABLE "sessions" ADD "userAgent" character varying;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "sessions" DROP COLUMN "userAgent";`.execute(db);
  await sql`ALTER TABLE "sessions" DROP COLUMN "lastSeenIp";`.execute(db);
  await sql`ALTER TABLE "sessions" DROP COLUMN "lastSeenAt";`.execute(db);
  await sql`ALTER TABLE "sessions" DROP COLUMN "createdAt";`.execute(db);
}
