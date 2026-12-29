import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TYPE "audit_action_enum" ADD VALUE 'account.delete';`.execute(db);
  await sql`ALTER TABLE "users" ADD COLUMN "deletionRequestedAt" timestamp with time zone`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "users" DROP COLUMN "deletionRequestedAt"`.execute(db);
  await sql`DELETE FROM "auditLog" WHERE "action" = 'account.delete';`.execute(db);
  await sql`ALTER TYPE "audit_action_enum" RENAME TO "audit_action_enum_old";`.execute(db);
  await sql`CREATE TYPE "audit_action_enum" AS ENUM ('repository.delete','repository.disable-worm','family.lift-wait','billing.admin');`.execute(
    db,
  );
  await sql`ALTER TABLE "auditLog" ALTER COLUMN "action" TYPE audit_action_enum USING "action"::text::audit_action_enum;`.execute(
    db,
  );
  await sql`DROP TYPE "audit_action_enum_old";`.execute(db);
}
